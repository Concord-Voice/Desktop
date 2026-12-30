@echo off
setlocal
if not exist "native\target\x86_64-pc-windows-msvc\release\concord_media_ffi.lib" exit /b 1
for /f "usebackq tokens=*" %%i in (`"%ProgramFiles(x86)%\Microsoft Visual Studio\Installer\vswhere.exe" -latest -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath`) do set "VS_INSTALL=%%i"
if not defined VS_INSTALL exit /b 1
call "%VS_INSTALL%\Common7\Tools\VsDevCmd.bat" -arch=x64 -no_logo
if errorlevel 1 exit /b 1
cl /nologo /std:c11 /W4 /WX /I native\concord-media-ffi\include native\concord-media-ffi\tests\c_abi_test.c "/Fo:%TEMP%\c_abi_test.obj" "/Fe:%TEMP%\c_abi_test.exe" /link native\target\x86_64-pc-windows-msvc\release\concord_media_ffi.lib ws2_32.lib userenv.lib bcrypt.lib ntdll.lib synchronization.lib
if errorlevel 1 exit /b 1
"%TEMP%\c_abi_test.exe"
