'use strict';
/* ================================================================
   MyROG Launcher — gamepad support (Xbox / ROG Ally controllers)

   A       → Play selected game
   X       → Edit selected game
   Y       → Toggle favorite
   B       → Back (close modal / clear selection)
   Start   → Toggle fullscreen
   View    → Toggle on-screen hints
   D-pad / left stick → move selection
   LB/RB   → previous / next filter chip
   ================================================================ */
(function () {
  const A = window.AppApi;
  if (!A) return;

  const prevButtons = [];
  let lastMove = 0;
  const MOVE_COOLDOWN = 230; // ms — stick repeat rate
  let connectedName = '';

  function pad() {
    if (!navigator.getGamepads) return null;
    const pads = navigator.getGamepads();
    for (const p of pads) {
      if (p && p.connected && p.buttons && p.buttons.length) return p;
    }
    return null;
  }

  function isDown(gp, i) {
    const b = gp.buttons[i];
    return !!(b && (b.pressed || b.value > 0.5));
  }

  function edge(gp, i) {
    const now = isDown(gp, i);
    const was = !!prevButtons[i];
    prevButtons[i] = now;
    return now && !was;
  }

  function currentChipIndex() {
    const chips = Array.from(document.querySelectorAll('#filterBar .chip'));
    return chips.findIndex((c) => c.classList.contains('active'));
  }

  function moveFilter(dir) {
    const chips = Array.from(document.querySelectorAll('#filterBar .chip'));
    if (!chips.length) return;
    let idx = chips.findIndex((c) => c.classList.contains('active'));
    if (idx < 0) idx = 0;
    idx = (idx + dir + chips.length) % chips.length;
    chips[idx].click();
    chips[idx].scrollIntoView({ block: 'nearest', inline: 'center' });
  }

  function poll() {
    const gp = pad();
    if (!gp) return;

    const now = performance.now();

    /* --- directional movement --- */
    let dx = 0;
    let dy = 0;
    const ax = gp.axes[0] || 0;
    const ay = gp.axes[1] || 0;
    if (isDown(gp, 14) || ax < -0.55) dx = -1;
    else if (isDown(gp, 15) || ax > 0.55) dx = 1;
    if (isDown(gp, 12) || ay < -0.55) dy = -1;
    else if (isDown(gp, 13) || ay > 0.55) dy = 1;

    if ((dx || dy) && !A.state.modalStack.length && now - lastMove > MOVE_COOLDOWN) {
      lastMove = now;
      A.moveSelection(dy ? dy * A.gridCols() : dx);
    }

    /* --- buttons --- */
    if (edge(gp, 0)) { // A — play
      if (!A.state.modalStack.length && A.state.selectedId) A.launchGame(A.state.selectedId);
    }
    if (edge(gp, 2)) { // X — edit
      if (!A.state.modalStack.length && A.state.selectedId) A.openGameForm(A.getGame(A.state.selectedId));
    }
    if (edge(gp, 3)) { // Y — favorite
      if (!A.state.modalStack.length && A.state.selectedId) A.toggleFav(A.state.selectedId);
    }
    if (edge(gp, 1)) { // B — back
      if (A.state.modalStack.length) A.state.modalStack[A.state.modalStack.length - 1].close();
      else A.selectTile(null);
    }
    if (edge(gp, 9)) A.toggleFullscreen(); // Start
    if (edge(gp, 8)) A.toggleHints();      // View / Select
    if (edge(gp, 4)) moveFilter(-1);       // LB
    if (edge(gp, 5)) moveFilter(1);        // RB
  }

  setInterval(poll, 55);

  window.addEventListener('gamepadconnected', (e) => {
    connectedName = (e.gamepad && e.gamepad.id) || 'Controller';
    A.toast('🎮 Controller connected — ' + connectedName.slice(0, 48), 'ok');
  });
  window.addEventListener('gamepaddisconnected', () => {
    if (connectedName) A.toast('Controller disconnected', 'warn');
    connectedName = '';
  });
})();