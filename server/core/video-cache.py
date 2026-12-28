"""Fetch verified project videos to an expendable per-account playback cache."""
import contextlib, fcntl, hashlib, json, os, re, runpy, socket, sys, tempfile, time
from pathlib import Path
from types import SimpleNamespace

home = Path.home()
cache = home/'.cache/feather-playback'
limit = 3 * 2**30
# Set FEATHER_VIDEO_BROKER=1 on hosts that fetch through the shared socket.
broker = os.environ.get('FEATHER_VIDEO_BROKER') == '1'


def require(ok):
    if not ok:
        raise ValueError('invalid archive metadata')


def prune(room=limit):
    entries = sorted((p for p in cache.iterdir() if re.fullmatch(
        r'[0-9a-f]{64}\.(mp4|mov|webm|mkv|m4v)', p.name) and not p.is_symlink()),
        key=lambda p:p.stat().st_mtime, reverse=True)
    for p in entries:
        s = p.stat()
        if s.st_size > room or s.st_mtime < time.time()-86400:
            p.unlink()
        else:
            room -= s.st_size


def receive(item, dest):
    request = dict(action='get', hash=item['sha256'], remote=item['remote'],
                   path=item['path'], size=item['size'])
    with socket.socket(socket.AF_UNIX) as sock:
        sock.settimeout(180)
        sock.connect('/run/feather-shared-room.sock')
        sock.sendall(json.dumps(request).encode()+b'\n')
        with sock.makefile('rb') as src, dest.open('xb') as out:
            require(json.loads(src.readline(4096))['ok'])
            while chunk := src.read(1024*1024):
                require(out.tell()+len(chunk) <= item['size'])
                out.write(chunk)


def playback(p):
    require(p.is_relative_to(home/'projects') and p.resolve()==p and
            p.suffix.lower() in ('.mp4','.mov','.webm','.mkv','.m4v'))
    ptr = Path(str(p)+'.cold.txt')
    require(ptr.resolve()==ptr and ptr.is_file() and ptr.stat().st_size<=16384)
    raw = ptr.read_text()
    fields = dict(line.split(': ',1) for line in raw.splitlines() if ': ' in line)
    digest, size = fields['sha256'], int(fields['Bytes'])
    require(fields['Original']==str(p) and re.fullmatch('[a-f0-9]{64}',digest) and 0<size<=limit)
    remote = fields.get('Object')
    if remote:
        require(fields['Archive']=='BX31' and re.fullmatch(r'\d{4}-\d\d-\d\d-[a-f0-9]{24}/\d{1,4}',remote))
        if not broker:
            batch, index = remote.split('/')
            row = json.loads((home/'.local/state/feather-archive'/(batch+'.json')).read_text())[int(index)]
            require((row['path'],row['sha256'],row['remote'],row['size'])==(str(p),digest,remote,size))
    else:
        require(not broker and 'Archive' not in fields and 'Object' not in fields)
        require(any(f'`{p}`' in line and digest[:12] in line for line in
                    (home/'wiki/Cold-archive.md').read_text().splitlines()))
    target = cache/(digest+p.suffix.lower())
    if not target.is_symlink() and target.is_file() and target.stat().st_size==size:
        os.utime(target,None)
        return target
    item = dict(path=str(p),sha256=digest,size=size,remote=remote or str(p)[1:])
    prune(limit-size)
    with contextlib.ExitStack() as stack:
        folder = Path(stack.enter_context(tempfile.TemporaryDirectory(dir=cache)))
        if broker:
            src = folder/'incoming'
            receive(item,src)
        else:
            cold = runpy.run_path(str(home/'bin/cold'))
            room = runpy.run_path(str(home/'.local/bin/feather-room'))
            _,lease = room['reserve_job'](SimpleNamespace(peak=size/2**30+.03,reserve=24,small=False,wait=0))
            stack.enter_context(lease)
            cold['fetch'](cold['new'] if remote else cold['old'](),[item],folder)
            src = folder/item['remote']
        require(src.stat().st_size==size and src.resolve()==src)
        with src.open('rb') as f:
            require(hashlib.file_digest(f,'sha256').hexdigest()==digest)
        require(ptr.read_text()==raw)
        src.chmod(0o600)
        os.utime(src,None)
        os.replace(src,target)
        return target


if __name__=='__main__':
    os.umask(0o077)
    cache.mkdir(mode=0o700,parents=True,exist_ok=True)
    require(cache.resolve()==cache and cache.stat().st_uid==os.getuid())
    with (cache/'transfer.lock').open('a') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX)
        if sys.argv[1]=='--prune':
            prune()
        else:
            with contextlib.redirect_stdout(sys.stderr):
                result=playback(Path(sys.argv[1]))
            print(result)
