' =====================================================================
'  launch-game.vbs <gameId>
'  Hidden helper used by the MyROG Rainmeter skin: POSTs to the local
'  MyROG Launcher API so the game starts exactly like pressing Play.
'  If the launcher is not running, opens its web UI as a fallback.
' =====================================================================
Option Explicit

Dim id, http, url

If WScript.Arguments.Count < 1 Then WScript.Quit 1
id = WScript.Arguments(0)
If id = "-" Or Len(id) = 0 Then WScript.Quit 1

url = "http://localhost:8383/api/games/" & id & "/launch"

On Error Resume Next
Set http = CreateObject("MSXML2.XMLHTTP")
http.Open "POST", url, False
http.Send

If Err.Number <> 0 Then
  Err.Clear
  ' Launcher not running → open the web UI instead
  CreateObject("Wscript.Shell").Run "http://localhost:8383", 1, False
End If