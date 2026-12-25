"""Put the 3D view's files (build_site.py) in a Cloudflare R2 bucket, for the site to show from there.

  python3 tools/upload_r2.py <site dir> --bucket <name> --public <https address> [--origin <https address>]
                             [--keys <file>] [--dry-run] [--all] [--check]

  <site dir>   what build_site.py wrote: wwwroot/r, with a folder for each format in it (1/)
  --public     the address the bucket answers at: a subdomain of its own, not its r2.dev address
               (rate-limited, and nothing is cached there)
  --origin     the site that shows the files; asked for as that site's pages ask for them
  --keys       where the token is kept: ~/.config/skinstats/r2.env if not given
  --dry-run    say what would be sent, and send nothing
  --all        send every file, also those that are there as they are: after a change of HOLD below
  --check      send nothing; only ask for a few files at the public address

It needs the account id and an R2 API token's two halves: R2_ACCOUNT_ID, R2_ACCESS_KEY_ID and
R2_SECRET_ACCESS_KEY, from the environment, else from the keys file (a NAME=value line for each;
outside the repository, and readable by its owner only), else it asks. The token needs "Object Read
& Write" on this bucket and nothing more. Nothing but Python is needed.

Safe to run over a bucket in use, and to run again after it was stopped: a file that is there
already, byte for byte, is not sent; every file goes in before the first that names it (ORDER); and
nothing is ever taken away, since a page opened before this build still asks for the last one's.
The bytes that arrived are checked against those that left. What it prints last is the address to
put in View3d:Scene (appsettings.json), and only if the public address answered as it has to.

To be set up once, in Cloudflare's dashboard, before the files are first asked for:
  1. the bucket, and its custom domain
  2. a response header transform rule for that hostname: Access-Control-Allow-Origin set to * .
     The bucket's own CORS policy does it too, but only answers a request that names its origin,
     and whatever was cached without the header goes on being sent without it until it is purged
  3. a cache rule for that hostname: eligible for cache, edge and browser both as the files' own
     Cache-Control says. Without it the .json and .txt files are fetched from the bucket every
     time, and the domain's own browser setting may hold an item list for hours
"""
import argparse, datetime, getpass, hashlib, hmac, http.client, os, re, ssl, sys, threading, time
import urllib.error, urllib.parse, urllib.request
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor

TYPES = {'.bin': 'application/octet-stream', '.json': 'application/json', '.txt': 'text/plain; charset=utf-8',
         '.avif': 'image/avif', '.webp': 'image/webp', '.png': 'image/png'}
HASHED = re.compile(r'\.[0-9a-f]{12}\.[a-z0-9]+$')      # its hash is in its name (build_site.py: put)
LISTS = re.compile(r'^\d+/(i/[^/]+|set)\.json$')        # which files an item has, and what the settings panel offers (setting.py): what is asked for by a name that stays
# How long a copy may be kept. Any but a list is asked for by a name or a ?v= that its contents
# decide. A list that is five minutes old names files that are all still there.
HOLD = {True: 'public, max-age=300, stale-while-revalidate=86400', False: 'public, max-age=31536000, immutable'}
# What names nothing first, then the records that name those, the lists that name both, and last the scene
ORDER = [lambda k: HASHED.search(k), lambda k: not LISTS.match(k) and not k.endswith('/scene.bin'), lambda k: LISTS.match(k), lambda k: True]
WORKERS, TRIES = 32, 6


class Refused(Exception):
    """An answer that asking again will not change."""


class Bucket:
    """The little of S3 that is needed, signed as its version 4 signatures are."""
    def __init__(self, endpoint, name, key, secret):
        u = urllib.parse.urlsplit(endpoint)
        self.tls, self.host, self.name, self.key, self.secret = u.scheme == 'https', u.netloc, name, key, secret
        self.own = threading.local(); self.context = ssl.create_default_context() if self.tls else None

    def _sign(self, method, path, query, headers, digest):
        now = datetime.datetime.now(datetime.timezone.utc); stamp, day = now.strftime('%Y%m%dT%H%M%SZ'), now.strftime('%Y%m%d')
        h = {k.lower(): v for k, v in headers.items()}; h.update({'host': self.host, 'x-amz-date': stamp, 'x-amz-content-sha256': digest})
        names = ';'.join(sorted(h)); scope = day + '/auto/s3/aws4_request'
        asked = '\n'.join([method, path, query, ''.join('%s:%s\n' % (k, h[k].strip()) for k in sorted(h)), names, digest])
        text = '\n'.join(['AWS4-HMAC-SHA256', stamp, scope, hashlib.sha256(asked.encode()).hexdigest()])
        k = ('AWS4' + self.secret).encode()
        for part in (day, 'auto', 's3', 'aws4_request', text): k = hmac.new(k, part.encode(), hashlib.sha256).digest()
        h['authorization'] = 'AWS4-HMAC-SHA256 Credential=%s/%s, SignedHeaders=%s, Signature=%s' % (self.key, scope, names, k.hex())
        return h

    def ask(self, method, key='', query=None, headers=None, body=b''):
        """-> (headers, body). Asks again, ever later, where that may help; each thread has a connection of its own."""
        path = '/' + urllib.parse.quote(self.name + ('/' + key if key else ''), safe='/-_.~')
        q = '&'.join('%s=%s' % (urllib.parse.quote(k, safe='-_.~'), urllib.parse.quote(v, safe='-_.~')) for k, v in sorted((query or {}).items()))
        digest = hashlib.sha256(body).hexdigest(); why = None
        for n in range(TRIES):
            if n: time.sleep(min(30, 0.5 * 2 ** n))
            try:
                line = getattr(self.own, 'line', None)
                if line is None:
                    line = self.own.line = http.client.HTTPSConnection(self.host, timeout=60, context=self.context) if self.tls else http.client.HTTPConnection(self.host, timeout=60)
                line.request(method, path + ('?' + q if q else ''), body=body or None, headers=self._sign(method, path, q, headers or {}, digest))
                r = line.getresponse(); got = r.read()
            except (OSError, http.client.HTTPException) as e:
                self.own.line = None; why = e; continue
            if r.status < 300: return r.headers, got
            why = '%d %s' % (r.status, (re.search(rb'<Code>([^<]*)', got) or [b'', got[:200]])[1].decode('utf-8', 'replace'))
            if r.status < 500 and r.status not in (408, 429): raise Refused(why)
        raise RuntimeError('%s %s: %s, %d times' % (method, key or self.name, why, TRIES))

    def held(self):
        """-> {name: (md5, bytes)} of everything in the bucket"""
        out, more = {}, None
        while True:
            q = {'list-type': '2', 'max-keys': '1000'}
            if more: q['continuation-token'] = more
            root = ET.fromstring(self.ask('GET', query=q)[1]); tag = lambda e, n: next((c.text for c in e if c.tag.split('}')[-1] == n), None)
            for e in root:
                if e.tag.split('}')[-1] == 'Contents': out[tag(e, 'Key')] = (tag(e, 'ETag').strip('"'), int(tag(e, 'Size')))
            more = tag(root, 'NextContinuationToken')
            if not more: return out

    def put(self, key, path):
        with open(path, 'rb') as f: body = f.read()
        head = {'content-type': TYPES[os.path.splitext(key)[1]], 'cache-control': HOLD[bool(LISTS.match(key))]}
        got = self.ask('PUT', key, headers=head, body=body)[0].get('ETag', '').strip('"')
        if got != hashlib.md5(body).hexdigest(): raise RuntimeError('%s did not arrive as it was sent' % key)
        return len(body)


def files(site):
    """-> {name in the bucket: path}. Only a format's folder, and no kind of file that a build does not write."""
    out = {}
    for n in sorted(os.listdir(site)):
        if not n.isdigit() or not os.path.isdir(os.path.join(site, n)): continue
        for d, _, names in os.walk(os.path.join(site, n)):
            for f in names:
                p = os.path.join(d, f)
                if f.startswith('.') or f in ('sizes.json', 'now.json') or p.endswith('/m/index.json'): continue          # the build's notes to itself
                if os.path.splitext(f)[1] not in TYPES: sys.exit('%s is no file of a build' % p)
                out[os.path.relpath(p, site).replace(os.sep, '/')] = p
    return out


def md5(path):
    with open(path, 'rb') as f: return hashlib.md5(f.read()).hexdigest()


def send(bucket, want, have, every, dry):
    """What is not there yet, a kind at a time."""
    with ThreadPoolExecutor(8) as ex: same = dict(zip(want, ex.map(lambda k: not every and k in have and have[k][0] == md5(want[k]), want)))
    left = [k for k in sorted(want) if not same[k]]; size = sum(os.path.getsize(want[k]) for k in left)
    print('%d files in the build, %d of them there already; to send: %d, %.1f MB' % (len(want), len(want) - len(left), len(left), size / 1e6))
    old = [k for k in have if k not in want]
    if old: print('%d files of earlier builds are left where they are, %.1f MB' % (len(old), sum(have[k][1] for k in old) / 1e6))
    if dry: return
    t = time.time(); done = sent = 0; lock = threading.Lock()
    for kind in ORDER:
        batch = [k for k in left if kind(k)]; left = [k for k in left if not kind(k)]
        with ThreadPoolExecutor(WORKERS) as ex:
            jobs = [ex.submit(bucket.put, k, want[k]) for k in batch]
            try:
                for j in jobs:
                    n = j.result()
                    with lock: done += 1; sent += n
                    if done % 2000 == 0: print('  %d sent, %.0f MB, %d s' % (done, sent / 1e6, time.time() - t), flush=True)
            except BaseException:
                ex.shutdown(wait=True, cancel_futures=True); raise          # the kinds after this one name what did not go in
    if done: print('sent %d files, %.1f MB, in %d s' % (done, sent / 1e6, time.time() - t))


def check(public, origin, want):
    """Ask for one file of each kind as a page of the site does. -> what is wrong."""
    wrong, one = [], {}
    for k in sorted(want): one.setdefault((os.path.splitext(k)[1], bool(LISTS.match(k))), k)
    last = max((k for k in want if k.endswith('/scene.bin')), key=lambda k: int(k.split('/')[0])); one['scene'] = last
    for k in dict.fromkeys(one.values()):
        with open(want[k], 'rb') as f: body = f.read()
        # by an address nobody has asked for, so that no copy from before an upload is what answers
        url = '%s/%s?v=%s' % (public, k, hashlib.sha256(body).hexdigest()[:12] if k == last else 'check%d' % time.time())
        ask = lambda: urllib.request.urlopen(urllib.request.Request(url, headers={'Origin': origin, 'User-Agent': 'Mozilla/5.0 (compatible; upload-check)'}), timeout=30)
        try:
            with ask() as r: got, h = r.read(), r.headers
            with ask() as r: r.read(); kept = r.headers.get('cf-cache-status')
        except urllib.error.HTTPError as e: wrong.append('%s: %d' % (k, e.code)); continue
        except OSError as e: wrong.append('%s: %s' % (k, e)); continue
        say = []
        if got != body: say.append('other bytes than were sent')
        if h.get('Access-Control-Allow-Origin') not in ('*', origin): say.append('no Access-Control-Allow-Origin, so a browser will not hand it to the page')
        if h.get_content_type() != TYPES[os.path.splitext(k)[1]].split(';')[0]: say.append('sent as ' + h.get_content_type())
        if 'max-age' not in h.get('Cache-Control', ''): say.append('Cache-Control is "%s"' % h.get('Cache-Control', ''))
        wrong += ['%s: %s' % (k, s) for s in say]
        print('  %-44s %s%s' % (k, 'wrong' if say else 'right', '' if kept is None else ', cache: ' + kept + (' (should be HIT: see the cache rule above)' if kept not in ('HIT', 'REVALIDATED', 'UPDATING', 'STALE') else '')))
    return wrong, last


def kept(path):
    """The NAME=value lines of the keys file, and nothing if there is none."""
    path = os.path.expanduser(path)
    if not os.path.exists(path): return {}
    if os.stat(path).st_mode & 0o077: sys.exit('%s can be read by others: chmod 600 it first' % path)
    lines = [l.strip().partition('=') for l in open(path, encoding='utf-8') if '=' in l and not l.lstrip().startswith('#')]
    return {k.strip(): v.strip().strip('"\'') for k, _, v in lines}


def main():
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0]); add = ap.add_argument
    add('site'); add('--bucket', required=True); add('--public', required=True); add('--origin'); add('--keys', default='~/.config/skinstats/r2.env')
    for flag in ('--dry-run', '--all', '--check'): add(flag, action='store_true')
    a = ap.parse_args(); public = a.public.rstrip('/'); want = files(a.site); origin = (a.origin or public).rstrip('/')
    if not any(k.endswith('/scene.bin') for k in want): sys.exit('%s has no build in it (tools/build_site.py)' % a.site)
    if not re.match(r'https://|http://(127\.0\.0\.1|localhost)[:/]', public + '/'): sys.exit('--public has to be an https address')
    if '.r2.dev' in public: sys.exit('--public is the bucket\'s r2.dev address, which is rate-limited: give it a domain of its own')
    if not a.check:
        keys = kept(a.keys); ask = lambda name, what, how=input: os.environ.get(name) or keys.get(name) or how(what + ': ').strip()
        end = os.environ.get('R2_ENDPOINT') or 'https://%s.r2.cloudflarestorage.com' % ask('R2_ACCOUNT_ID', 'Account id')
        bucket = Bucket(end, a.bucket, ask('R2_ACCESS_KEY_ID', 'Access key id (not shown)', getpass.getpass), ask('R2_SECRET_ACCESS_KEY', 'Secret access key (not shown)', getpass.getpass))
        try: send(bucket, want, bucket.held(), a.all, a.dry_run)
        except Refused as e: sys.exit('R2 refused: %s. Is it the right account, bucket and token?' % e)
        except RuntimeError as e: sys.exit('Stopped: %s. Run it again to go on from here.' % e)
        except KeyboardInterrupt: sys.exit('\nStopped. Run it again to go on from here.')
        if a.dry_run: return
    print('asking at %s:' % public); wrong, last = check(public, origin, want)
    if wrong: sys.exit('Not ready for the site yet:\n  ' + '\n  '.join(wrong))
    print('Ready. View3d:Scene = "%s/%s?v=%s"' % (public, last, hashlib.sha256(open(want[last], 'rb').read()).hexdigest()[:12]))


if __name__ == '__main__': main()
