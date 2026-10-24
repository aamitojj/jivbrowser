"""Create fake Chrome/Edge/Firefox profiles for the browser-import unit tests (no real user data)."""
import json, os, sqlite3, shutil
ROOT = os.path.join(os.path.dirname(__file__), '..', 'tests', 'fixtures', 'import')
shutil.rmtree(ROOT, ignore_errors=True)
def chrome_us(ms): return (ms + 11644473600000) * 1000
for vendor in [('Google', 'Chrome'), ('Microsoft', 'Edge')]:
    d = os.path.join(ROOT, 'Local', vendor[0], vendor[1], 'User Data', 'Default'); os.makedirs(d)
    json.dump({'profile': {'last_used': 'Default'}}, open(os.path.join(d, '..', 'Local State'), 'w'))
    bm = {'roots': {'bookmark_bar': {'type': 'folder', 'name': 'Bookmarks bar', 'children': [
            {'type': 'url', 'name': vendor[1] + ' News', 'url': 'https://news.example.com/'},
            {'type': 'folder', 'name': 'Travel', 'children': [{'type': 'url', 'name': 'Visa info', 'url': 'https://travel.state.gov/'}]}]},
          'other': {'type': 'folder', 'name': 'Other', 'children': [{'type': 'url', 'name': 'Bad', 'url': 'javascript:alert(1)'}, {'type': 'url', 'name': 'Wiki', 'url': 'https://wikipedia.org/'}]},
          'synced': {'type': 'folder', 'name': 'Mobile', 'children': []}}}
    json.dump(bm, open(os.path.join(d, 'Bookmarks'), 'w'))
    db = sqlite3.connect(os.path.join(d, 'History'))
    db.execute('CREATE TABLE urls(id INTEGER PRIMARY KEY, url TEXT, title TEXT, visit_count INTEGER, typed_count INTEGER, last_visit_time INTEGER, hidden INTEGER DEFAULT 0)')
    db.execute('CREATE TABLE logins(origin_url TEXT, password_value BLOB)')  # must never be read
    db.execute("INSERT INTO logins VALUES('https://bank.example', x'00')")
    for i, (u, t) in enumerate([('https://example.com/a', 'Example A'), ('https://example.org/b', 'Example B'), ('https://hidden.example/', 'Hidden')]):
        db.execute('INSERT INTO urls(url,title,visit_count,typed_count,last_visit_time,hidden) VALUES(?,?,?,?,?,?)', (u, t, 3 + i, 1, chrome_us(1760000000000 + i * 60000), 1 if 'hidden' in u else 0))
    db.commit(); db.close()
ff = os.path.join(ROOT, 'Roaming', 'Mozilla', 'Firefox'); prof = os.path.join(ff, 'Profiles', 'abcd.default-release'); os.makedirs(prof)
open(os.path.join(ff, 'profiles.ini'), 'w').write('[Install1234]\nDefault=Profiles/abcd.default-release\nLocked=1\n\n[Profile0]\nName=default-release\nIsRelative=1\nPath=Profiles/abcd.default-release\n')
db = sqlite3.connect(os.path.join(prof, 'places.sqlite'))
db.execute('CREATE TABLE moz_places(id INTEGER PRIMARY KEY, url TEXT, title TEXT, visit_count INTEGER, hidden INTEGER DEFAULT 0, last_visit_date INTEGER)')
db.execute('CREATE TABLE moz_bookmarks(id INTEGER PRIMARY KEY, type INTEGER, fk INTEGER, parent INTEGER, position INTEGER, title TEXT, guid TEXT)')
db.executemany('INSERT INTO moz_places VALUES(?,?,?,?,?,?)', [(1, 'https://mozilla.org/', 'Mozilla', 5, 0, 1760000000000 * 1000), (2, 'https://firefox.example/news', 'FF News', 2, 0, 1760000100000 * 1000), (3, 'https://never.example/', 'Never visited', 0, 0, None)])
db.executemany('INSERT INTO moz_bookmarks VALUES(?,?,?,?,?,?,?)', [
    (1, 2, None, 0, 0, '', 'root________'), (2, 2, None, 1, 0, 'menu', 'menu________'), (3, 2, None, 1, 1, 'toolbar', 'toolbar_____'), (4, 2, None, 1, 2, 'unfiled', 'unfiled_____'),
    (10, 1, 1, 3, 0, 'Mozilla', 'aaaaaaaaaaaa'), (11, 2, None, 3, 1, 'Reading', 'bbbbbbbbbbbb'), (12, 1, 3, 11, 0, 'Never', 'cccccccccccc'), (13, 1, 2, 4, 0, 'FF News', 'dddddddddddd')])
db.commit(); db.close()
print('fixtures in', os.path.abspath(ROOT))
