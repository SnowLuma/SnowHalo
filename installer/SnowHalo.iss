#include "..\dist\publish\AppInfo.iss"

[Setup]
AppId={{{#AppId}}
AppName=SnowHalo
AppVersion={#AppVersion}
AppPublisher=SnowLuma
AppPublisherURL={#RepositoryUrl}
DefaultDirName={autopf}\SnowHalo
DefaultGroupName=SnowHalo
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir=..\dist
OutputBaseFilename=SnowHalo-Setup-{#AppVersion}-x64
SetupIconFile=..\assets\brand\favicon.ico
UninstallDisplayIcon={app}\SnowHalo.exe
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
CloseApplications=yes

[Languages]
Name: "chinesesimp"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "创建桌面快捷方式"

[Files]
Source: "..\dist\publish\*"; DestDir: "{app}"; Excludes: "AppInfo.iss"; Flags: recursesubdirs ignoreversion

[Icons]
Name: "{group}\SnowHalo"; Filename: "{app}\SnowHalo.exe"
Name: "{autodesktop}\SnowHalo"; Filename: "{app}\SnowHalo.exe"; Tasks: desktopicon

[Registry]
Root: HKCU; Subkey: "Software\Classes\snowhalo"; ValueType: string; ValueName: ""; ValueData: "URL:SnowHalo Protocol"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\snowhalo"; ValueType: string; ValueName: "URL Protocol"; ValueData: ""
Root: HKCU; Subkey: "Software\Classes\snowhalo\DefaultIcon"; ValueType: string; ValueName: ""; ValueData: "{app}\SnowHalo.exe,0"
Root: HKCU; Subkey: "Software\Classes\snowhalo\shell\open\command"; ValueType: string; ValueName: ""; ValueData: """{app}\SnowHalo.exe"" ""%1"""

[Run]
Filename: "{app}\SnowHalo.exe"; Description: "启动 SnowHalo"; Flags: nowait postinstall skipifsilent
