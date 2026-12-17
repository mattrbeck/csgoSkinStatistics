"""Keep a copy of what the 3D files are built from in a private R2 bucket, and bring it back.

  python3 tools/backup_r2.py --bucket <name>                    # send what is not there yet
  python3 tools/backup_r2.py --bucket <name> --restore <dir>    # fetch it all into <dir>, checked
                             [--keys <file>] [--dry-run]

What is kept, each under its own folder of the bucket:

  pack/         docs/prototypes/pack. Its August base (catalog.json, mesh/ and the pictures they
                name) cannot be made again; the rest saves an afternoon of extracting
  sitecache/    build_site.py's encoded pictures, the stickers' too: with these it can build without
                the 9 GB the stickers come from
  shaders/      the game's decompiled shaders, which the renderer's own were written from
  depot/        which version of the game it all came from, and which of its files

The game's archives are not kept: Steam hands them out (pipeline/allskins/depot_plan.py).

The bucket has to be private: no custom domain, no r2.dev address. The keys are upload_r2.py's,
from the same file; their token has to name this bucket as well. A file that is there already, byte
for byte, is not sent again, and nothing is ever taken away.
"""
import argparse, getpass, hashlib, os, sys, time
from concurrent.futures import ThreadPoolExecutor
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from upload_r2 import Bucket, Refused, kept, md5   # noqa: E402

RENDER = os.path.dirname(HERE)
DEPOT = os.environ.get('CS2_DEPOT', os.path.expanduser('~/code/cs2-depot'))


def files():
    """-> {name in the bucket: path}"""
    out = {}
    pack = os.path.realpath(os.path.join(RENDER, '..', 'pack'))
    if not os.path.exists(os.path.join(pack, 'catalog.json')): sys.exit('no pack at %s' % pack)
    for name, root in (('pack', pack), ('sitecache', os.path.join(RENDER, 'data', 'sitecache')), ('shaders', os.path.join(DEPOT, 'extract', 'shaders'))):
        if not os.path.isdir(root): print('not here, so not kept: %s' % root); continue
        for d, _, names in os.walk(root):
            for f in names:
                if not f.startswith('.') and not f.endswith('.tmp'): out['%s/%s' % (name, os.path.relpath(os.path.join(d, f), root))] = os.path.join(d, f)
    for d, only in ((DEPOT, 'filelist'), (os.path.join(DEPOT, 'depot'), 'manifest_')):
        for f in os.listdir(d) if os.path.isdir(d) else ():
            if f.startswith(only) and f.endswith('.txt'): out['depot/' + f] = os.path.join(d, f)
    return out


def each(what, names, size):
    """Do a thing to every name, many at a time, saying how far it is."""
    t = time.time(); done = moved = 0
    with ThreadPoolExecutor(16) as ex:
        jobs = [ex.submit(what, k) for k in names]
        try:
            for j in jobs:
                moved += j.result(); done += 1
                if done % 1000 == 0: print('  %d of %d, %.0f of %.0f MB, %d s' % (done, len(names), moved / 1e6, size / 1e6, time.time() - t), flush=True)
        except BaseException:
            ex.shutdown(wait=True, cancel_futures=True); raise
    print('%d files, %.1f MB, in %d s' % (done, moved / 1e6, time.time() - t))


def main():
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0]); add = ap.add_argument
    add('--bucket', required=True); add('--restore', metavar='DIR'); add('--keys', default='~/.config/skinstats/r2.env'); add('--dry-run', action='store_true')
    a = ap.parse_args(); keys = kept(a.keys)
    ask = lambda name, what, how=input: os.environ.get(name) or keys.get(name) or how(what + ': ').strip()
    end = os.environ.get('R2_ENDPOINT') or 'https://%s.r2.cloudflarestorage.com' % ask('R2_ACCOUNT_ID', 'Account id')
    bucket = Bucket(end, a.bucket, ask('R2_ACCESS_KEY_ID', 'Access key id (not shown)', getpass.getpass), ask('R2_SECRET_ACCESS_KEY', 'Secret access key (not shown)', getpass.getpass))

    def put(k):
        with open(want[k], 'rb') as f: body = f.read()
        got = bucket.ask('PUT', k, headers={'content-type': 'application/octet-stream'}, body=body)[0].get('ETag', '').strip('"')
        if got != hashlib.md5(body).hexdigest(): raise RuntimeError('%s did not arrive as it was sent' % k)
        return len(body)

    def get(k):
        path = os.path.join(a.restore, *k.split('/')); body = bucket.ask('GET', k)[1]
        if hashlib.md5(body).hexdigest() != have[k][0]: raise RuntimeError('%s did not arrive as it is kept' % k)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path + '.tmp', 'wb') as f: f.write(body)
        os.replace(path + '.tmp', path)
        return len(body)

    try:
        have = bucket.held()
        if a.restore:
            if any(p in ('', '.', '..') for k in have for p in k.split('/')): sys.exit('a name in the bucket would land outside %s' % a.restore)
            here = lambda k: os.path.join(a.restore, *k.split('/'))
            left = [k for k in sorted(have) if not (os.path.exists(here(k)) and md5(here(k)) == have[k][0])]; size = sum(have[k][1] for k in left)
            print('%d files are kept, %d of them here already; to fetch: %d, %.1f MB' % (len(have), len(have) - len(left), len(left), size / 1e6))
            if not a.dry_run: each(get, left, size)
        else:
            want = files()
            with ThreadPoolExecutor(8) as ex: same = dict(zip(want, ex.map(lambda k: k in have and have[k][0] == md5(want[k]), want)))
            left = [k for k in sorted(want) if not same[k]]; size = sum(os.path.getsize(want[k]) for k in left)
            print('%d files, %.1f MB, %d of them kept already; to send: %d, %.1f MB' % (len(want), sum(map(os.path.getsize, want.values())) / 1e6, len(want) - len(left), len(left), size / 1e6))
            if not a.dry_run: each(put, left, size)
    except Refused as e: sys.exit('R2 refused: %s. Does the token name the bucket %s?' % (e, a.bucket))
    except RuntimeError as e: sys.exit('Stopped: %s. Run it again to go on from here.' % e)
    except KeyboardInterrupt: sys.exit('\nStopped. Run it again to go on from here.')


if __name__ == '__main__': main()
