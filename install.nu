def --wrapped checked [command: string, ...args: string] {
    ^$command ...$args
    if $env.LAST_EXIT_CODE != 0 {
        error make {msg: $'($command) failed with exit code ($env.LAST_EXIT_CODE).'}
    }
}

def require-artifact [artifact: path] {
    if not ($artifact | path exists) {
        error make {msg: $'The build did not produce ($artifact).'}
    }
}

def install-macos [local_release: path, destination: path, local: bool] {
    if (ps | where name == 'writeback' | is-not-empty) {
        error make {msg: 'Quit Writeback before installing the new build.'}
    }
    # With fermi-build on PATH, compile on fermi; bundling and signing need macOS.
    let remote = (not $local and $nu.os-info.arch == 'aarch64' and (which fermi-build | is-not-empty))
    let release = if $remote {
        let target = 'aarch64-apple-darwin'
        let release = ($local_release | path dirname | path join $target release)
        let npm = if $env.CARGO_NET_OFFLINE? == 'true' { 'npm ci --offline' } else { 'npm ci' }
        # The app reads its sync settings at compile time.
        let env_args = ([CARGO_NET_OFFLINE WRITEBACK_SYNC_PILOT WRITEBACK_SYNC_ENCRYPTED_PILOT WRITEBACK_SYNC_API_ORIGIN WRITEBACK_SYNC_OAUTH_CLIENT_ID]
            | where {|name| $name in $env }
            | each {|name| [--env $'($name)=($env | get $name)'] } | flatten)
        (checked fermi-build --mac ...$env_args
            --get $'($target)/release/writeback=($release | path join writeback)'
            -- sh -c $'($npm) && npm run tauri -- build --no-bundle --target ($target) --runner cargo-zigbuild -- --locked')
        with-env {APPLE_SIGNING_IDENTITY: '-'} {
            checked npm run tauri -- bundle --bundles app --target $target
        }
        $release
    } else {
        with-env {APPLE_SIGNING_IDENTITY: '-'} {
            checked npm run tauri -- build --bundles app -- --locked
        }
        $local_release
    }
    let app = ($release | path join bundle macos Writeback.app)
    require-artifact $app
    checked codesign --verify --deep --strict $app

    let parent = ($destination | path dirname)
    mkdir $parent
    let staging = (^mktemp -d ($parent | path join '.writeback-install.XXXXXX') | str trim)
    let backup = ($staging | path join Writeback.app)
    if ($destination | path exists) { mv $destination $backup }
    # Move the signed bundle so Launch Services doesn't find a second copy in target/.
    try {
        mv $app $destination
    } catch {|err|
        if ($backup | path exists) { mv $backup $destination }
        error make {msg: $err.msg}
    }
    checked codesign --verify --deep --strict $destination
    rm --recursive $staging
    checked /System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f -R -trusted $destination
    print $'Installed ($destination)'
}

def install-linux [release: path] {
    checked npm run tauri -- build --no-bundle -- --locked
    let executable = ($release | path join writeback)
    require-artifact $executable
    let bin_dir = ($nu.home-dir | path join .local bin)
    let destination = ($bin_dir | path join writeback)
    mkdir $bin_dir
    checked install -m 755 $executable $destination
    print $'Installed ($destination)'
}

def install-windows [release: path] {
    if (ps | where name =~ '(?i)^writeback(\.exe)?$' | is-not-empty) {
        error make {msg: 'Quit Writeback before installing the new build.'}
    }
    checked npm run tauri -- build --no-bundle -- --locked
    let executable = ($release | path join writeback.exe)
    require-artifact $executable
    let local = ($env.LOCALAPPDATA? | default ($nu.home-dir | path join AppData Local))
    let install_dir = ($local | path join Programs Writeback)
    let destination = ($install_dir | path join Writeback.exe)
    mkdir $install_dir
    cp --force $executable $destination

    let programs = ($env.APPDATA? | default ($nu.home-dir | path join AppData Roaming) | path join Microsoft Windows 'Start Menu' Programs)
    let shortcut = ($programs | path join Writeback.lnk)
    mkdir $programs
    let script = '$s = (New-Object -ComObject WScript.Shell).CreateShortcut($env:WB_LINK); $s.TargetPath = $env:WB_TARGET; $s.WorkingDirectory = $env:WB_DIR; $s.Save()'
    with-env {WB_LINK: $shortcut, WB_TARGET: $destination, WB_DIR: $install_dir} {
        checked powershell -NoProfile -Command $script
    }
    print $'Installed ($destination)'
    print $'Start Menu shortcut: ($shortcut)'
}

# Build and install the Writeback checkout containing this script.
def main [
    --offline  # Use installed npm dependencies and cached Cargo crates
    --open     # Launch Writeback after installing (macOS only)
    --local    # Compile here even if fermi-build is available (macOS only)
] {
    let os = $nu.os-info.name
    if $os not-in [macos linux windows] {
        error make {msg: $'Unsupported platform: ($os). Expected macOS, Linux or Windows.'}
    }
    if $open and $os != 'macos' {
        error make {msg: '--open is only supported on macOS.'}
    }
    cd $env.FILE_PWD
    # Public build settings, so installed apps need no environment variables.
    if $os in [macos linux] {
        $env.WRITEBACK_SYNC_ENCRYPTED_PILOT = ($env.WRITEBACK_SYNC_ENCRYPTED_PILOT? | default '1')
        $env.WRITEBACK_SYNC_API_ORIGIN = ($env.WRITEBACK_SYNC_API_ORIGIN? | default 'https://fermi.tail0d3a19.ts.net:9444')
        $env.WRITEBACK_SYNC_OAUTH_CLIENT_ID = ($env.WRITEBACK_SYNC_OAUTH_CLIENT_ID? | default 'client_01MAJZMM47TGJK3TYVKP0QQ3G4')
    }
    if $offline {
        $env.CARGO_NET_OFFLINE = 'true'
        if not ('node_modules' | path exists) {
            error make {msg: 'node_modules is missing; run without --offline first.'}
        }
    } else {
        checked npm ci
    }

    let metadata = (^cargo metadata --format-version 1 --no-deps --locked --manifest-path src-tauri/Cargo.toml | from json)
    let release = ($metadata.target_directory | path join release)
    match $os {
        'macos' => {
            let home_app = ($nu.home-dir | path join Applications Writeback.app)
            let shared_app = '/Applications/Writeback.app'
            let destination = if ($home_app | path exists) or not ($shared_app | path exists) { $home_app } else { $shared_app }
            install-macos $release $destination $local
            if $open { checked open $destination }
        }
        'linux' => { install-linux $release }
        'windows' => { install-windows $release }
    }
}
