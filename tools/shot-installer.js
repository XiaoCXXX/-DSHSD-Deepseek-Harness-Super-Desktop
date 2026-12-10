'use strict'
// 启动安装向导、用 PrintWindow 截图（即使被其它窗口遮住也能截到），然后关掉。
//   node tools/shot-installer.js <安装包路径> <输出 png>

const fs = require('node:fs')
const path = require('node:path')
const { spawn } = require('node:child_process')

const exe = process.argv[2]
const out = process.argv[3] || path.join('D:/Testing Arena/dsh-client/.verify', 'installer-window.png')
const ps = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')

const script = `
Add-Type -AssemblyName System.Drawing, System.Windows.Forms
$exe = '${exe.replace(/'/g, "''")}'
$out = '${out.replace(/\\/g, '\\\\').replace(/'/g, "''")}'
$p = Start-Process -FilePath $exe -PassThru
for ($i = 0; $i -lt 60; $i++) {
  Start-Sleep -Milliseconds 250
  $p.Refresh()
  if ($p.MainWindowHandle -ne 0) { break }
}
Start-Sleep -Milliseconds 1500
$h = $p.MainWindowHandle
if ($h -eq 0) { Write-Output 'NO_WINDOW'; exit 1 }

Add-Type @'
using System;
using System.Runtime.InteropServices;
public class Shot {
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr dc, uint flags);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
}
'@

$r = New-Object Shot+RECT
[Shot]::GetWindowRect($h, [ref]$r) | Out-Null
$w = $r.Right - $r.Left
$hh = $r.Bottom - $r.Top
Write-Output ("RECT {0}x{1}" -f $w, $hh)
$bmp = New-Object System.Drawing.Bitmap($w, $hh)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$hdc = $g.GetHdc()
# 2 = PW_RENDERFULLCONTENT（Win8.1+），对自绘窗口最可靠
[Shot]::PrintWindow($h, $hdc, 2) | Out-Null
$g.ReleaseHdc($hdc)
$g.Dispose()
$bmp.Save($out, [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()
Write-Output 'SAVED'
Start-Sleep -Milliseconds 300
$p.CloseMainWindow() | Out-Null
Start-Sleep -Milliseconds 1000
if (-not $p.HasExited) { $p.Kill() }
Write-Output 'CLOSED'
`

const file = path.join(process.env.TEMP, 'shot-installer.ps1')
fs.writeFileSync(file, script, 'utf8')
const child = spawn(ps, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', file], { stdio: 'inherit' })
child.on('exit', (code) => {
  console.log('screenshot script exit:', code)
  try { fs.rmSync(file, { force: true }) } catch { /* ignore */ }
})
