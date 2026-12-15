import os,subprocess,re,tarfile,glob
os.chdir('xroot')
files=set()
def add(f):
 if f in files:return
 if not os.path.isfile(f):raise FileNotFoundError(f)
 files.add(f)
 for n in re.findall(r'NEEDED.*?\[(.*?)\]',subprocess.check_output(['llvm-readelf','-d',f],text=True)):
  if not n.startswith('libc.musl'):add('usr/lib/'+n)
for b in 'Xvfb xterm twm xclock xkbcomp mkfontscale'.split():add('usr/bin/'+b)
add("usr/bin/links")
add("bin/busybox-extras")
add("usr/lib/libstdc++.so.6")
add('usr/lib/libXtst.so.6')
with tarfile.open('../x.tgz','w:gz',format=tarfile.GNU_FORMAT,dereference=True) as t:
 for f in sorted(files)+['usr/share/X11/xkb','usr/share/X11/locale','usr/share/X11/app-defaults','usr/share/fonts/dejavu/DejaVuSansMono.ttf','etc/fonts/fonts.conf','usr/share/fonts/misc/fonts.alias']+glob.glob('usr/share/fonts/misc/*.pcf.gz'):
  if 'pcf.gz' in f and os.path.basename(f).replace('-ISO8859-1','') not in ['cursor.pcf.gz','6x13.pcf.gz','8x13.pcf.gz','9x15.pcf.gz','10x20.pcf.gz','7x14.pcf.gz']:continue
  t.add(f)
