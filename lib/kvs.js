'use strict';
/**
 * Minimal Valve KeyValues parser (text VDF / ACF format).
 * Handles Steam's appmanifest_*.acf, appinfo/*.acf and libraryfolders.vdf.
 *
 * Example input:
 *   "AppState"
 *   {
 *     "appid"   "730"
 *     "name"    "Counter-Strike 2"
 *     "Tags"    [ "fps", "valve" ]
 *   }
 */

function tokenize(src) {
  const tokens = [];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    if (c === '"') {
      i++;
      let s = '';
      while (i < n && src[i] !== '"') {
        if (src[i] === '\\' && i + 1 < n) {
          const nx = src[i + 1];
          if (nx === 'n') s += '\n';
          else if (nx === 't') s += '\t';
          else s += nx; // covers \\ , \" and anything else
          i += 2;
        } else {
          s += src[i];
          i++;
        }
      }
      i++; // skip closing quote
      tokens.push({ t: 'str', v: s });
    } else if (c === '{' || c === '}' || c === '[' || c === ']') {
      tokens.push({ t: c });
      i++;
    } else if (/\s/.test(c)) {
      i++;
    } else {
      // bare token (unquoted number / word)
      let s = '';
      while (i < n && !/[\s{}[\]"]/.test(src[i])) {
        s += src[i];
        i++;
      }
      if (s) tokens.push({ t: 'str', v: s });
    }
  }
  return tokens;
}

function parse(src) {
  const tokens = tokenize(String(src == null ? '' : src));
  let pos = 0;

  function parseObject() {
    // pos is just past '{'
    const obj = {};
    while (pos < tokens.length && tokens[pos].t !== '}') {
      const keyTok = tokens[pos++];
      if (!keyTok) break;
      const key = String(keyTok.v == null ? '' : keyTok.v).trim();
      obj[key] = parseValue();
    }
    if (tokens[pos] && tokens[pos].t === '}') pos++;
    return obj;
  }

  function parseArray() {
    pos++; // consume '['
    const arr = [];
    while (pos < tokens.length && tokens[pos].t !== ']') {
      const tk = tokens[pos];
      if (tk.t === 'str' && tk.v === ',') { pos++; continue; } // tolerate commas
      arr.push(parseValue());
    }
    if (tokens[pos] && tokens[pos].t === ']') pos++;
    return arr;
  }

  function parseValue() {
    const tk = tokens[pos];
    if (!tk) return null;
    if (tk.t === '{') {
      pos++;
      return parseObject();
    }
    if (tk.t === '[') return parseArray();
    pos++;
    return tk.v;
  }

  // Named root:  "AppState" { ... }  →  { AppState: { ... } }
  const first = tokens[0];
  const second = tokens[1];
  if (first && first.t === 'str' && second && (second.t === '{' || second.t === '[')) {
    pos++;
    const root = {};
    root[String(first.v).trim()] = parseValue();
    return root;
  }
  return parseValue();
}

module.exports = { parse, tokenize };