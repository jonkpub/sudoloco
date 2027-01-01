#!/usr/bin/env python3
"""Build desktop binaries offline in Casket. Pre-fetch the locked Cargo graph."""
import argparse, json, os, shutil, subprocess, sys, tempfile
from pathlib import Path

src = Path(__file__).resolve().parents[1]
mac = sys.platform == 'darwin'
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('destination', type=Path, help='path that does not yet exist')
mode = parser.add_mutually_exclusive_group()
mode.add_argument('--bundle-only', action='store_true', help='reuse an existing macOS build')
mode.add_argument('--alpha', action='store_true', help='build just the Linux alpha host and PAM helper')
args = parser.parse_args()
if args.alpha and (sys.platform != 'linux' or os.getenv('DEADBOLT', '0') != '0'):
    parser.error('--alpha requires Linux with DEADBOLT unset or 0')
if args.alpha and (args.destination.exists() or args.destination.is_symlink()):
    parser.error('--alpha needs a new destination to keep the package isolated')
if not mac and sys.platform != 'linux':
    sys.exit('Requires macOS or Linux')
local_runner = src/'target'/'tools'/'casket'
runner = os.getenv('CASKET') or (str(local_runner) if local_runner.is_file() else shutil.which('casket'))
if not runner:
    sys.exit('Run scripts/get-casket.sh or set CASKET to the installed binary')
dest = args.destination.resolve()
rust = Path(subprocess.check_output(['rustc','--print','sysroot'], text=True).strip()).resolve()
cache = Path(os.getenv('CARGO_HOME', Path.home()/'.cargo')).resolve()

def run(stage, inputs, command, target):
    roots = []
    def read(name, source):
        source = str(source.resolve(strict=True))
        # Give the Linux alpha stable source and toolchain paths. Do not
        # embed a builder's temp directory or home in the executable.
        fixed = args.alpha and name in {'src', 'rust', 'registry', 'git'}
        roots.append(dict(name=name,kind='read',source=source, **({} if mac or fixed else dict(at=source))))
        return '/casket/' + name if fixed else source
    read('src', inputs)
    read('usr', Path('/usr'))
    if mac:
        read('bin', Path('/bin'))
        tools = Path(subprocess.check_output(['xcode-select','-p'],text=True).strip())
        read('xcode', tools.parent if tools.parent.name == 'Contents' else tools)
        sdk = subprocess.check_output(['xcrun','--sdk','macosx','--show-sdk-path'],text=True).strip()
        tools_bin = str(tools/'Toolchains/XcodeDefault.xctoolchain/usr/bin')
    else:
        # Merged-/usr systems may still have absolute /lib64 interpreters.
        for name in ['lib','lib64','bin']:
            p = Path('/')/name
            if p.exists():
                roots.append(dict(name=name,kind='read',source=str(p.resolve()),at=str(p)))
    env = dict(CARGO_PROFILE_DEV_STRIP='none',CARGO_PROFILE_RELEASE_STRIP='none',PATH='/usr/bin:/bin',LANG='C',CARGO_INCREMENTAL='0',
               CARGO_PROFILE_DEV_DEBUG='0',CARGO_NET_OFFLINE='true')
    if mac:
        env.update(SDKROOT=sdk,DEVELOPER_DIR=str(tools),PATH=tools_bin+':/usr/bin:/bin',
                   MACOSX_DEPLOYMENT_TARGET='14.0')
    if stage == 'host':
        toolchain = str(rust) if rust.is_relative_to('/usr') else read('rust',rust)
        env['PATH'] = toolchain + '/bin:' + env['PATH']
        for name in ['registry','git']:
            env[name.upper()] = read(name, cache/name)
        if args.alpha:
            # Ubuntu's cc can point into /etc/alternatives. Resolve on the
            # host and use only binaries already visible in the /usr input.
            for key, tool in [('CC', 'cc'), ('CXX', 'c++')]:
                binary = (Path('/usr/bin') / tool).resolve(strict=True)
                if not binary.is_relative_to('/usr') or not os.access(binary, os.X_OK):
                    sys.exit('Expected a compiler under /usr for the alpha build')
                env[key] = str(binary)
            env['CARGO_TARGET_X86_64_UNKNOWN_LINUX_GNU_LINKER'] = env['CC']
        env['ALPHA'] = '1' if args.alpha else '0'
        env['PROFILE'] = os.getenv('PROFILE','release')
        env['DEADBOLT'] = os.getenv('DEADBOLT', '1' if sys.platform == 'darwin' else '0')
    else:
        read('host',dest/'host')
        env['HOST'] = str(dest/'host')
    for name in ['home','tmp','work',stage]:
        roots.append(dict(name=name,kind='output' if name==stage else 'empty'))
    variables = [dict(name=k,value=dict(text=v)) for k,v in env.items()]
    for key, name in [('HOME','home'),('TMPDIR','tmp'),('OUT',stage),('CARGO_TARGET_DIR','work')]:
        variables.append(dict(name=key,value=dict(root=name)))
    action = dict(roots=roots, cwd=dict(root='src'),network='off',env=variables,
                  argv=[dict(root='bin',suffix='bash'),dict(root='src',suffix=command)])
    with tempfile.NamedTemporaryFile('w') as f:
        json.dump(action,f)
        f.flush()
        with subprocess.Popen([runner,'run',f.name,str(target)], stdout=subprocess.PIPE, stderr=subprocess.STDOUT) as proc:
            for line in proc.stdout:
                sys.stdout.buffer.write(line)
                sys.stdout.buffer.flush()
            if proc.wait():
                sys.exit(proc.returncode)

if not args.bundle_only:
    with tempfile.TemporaryDirectory() as folder:
        tree = Path(folder).resolve()
        for name in ['Cargo.toml','Cargo.lock','ios/Cargo.toml','ios/src/lib.rs','scripts/casket-host.sh']:
            (tree/name).parent.mkdir(parents=True,exist_ok=True)
            shutil.copyfile(src/name,tree/name)
        shutil.copytree(src/'crates',tree/'crates',ignore=shutil.ignore_patterns('target','node_modules','dist'))
        run('host',tree,'scripts/casket-host.sh',dest)
if mac:
    run('bundle',src/'macos','bundle.sh',dest.parent/(dest.name+'-mac'))
