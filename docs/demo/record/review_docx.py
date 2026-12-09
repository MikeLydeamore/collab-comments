# Simulate a Word reviewer: add new comments, a tracked change, and (optionally)
# append to an exported one.
import sys, zipfile, re, html
src, dst = sys.argv[1], sys.argv[2]
z = zipfile.ZipFile(src)
files = {n: z.read(n) for n in z.namelist()}
doc = files['word/document.xml'].decode()
com = files['word/comments.xml'].decode()
AUTHOR, DATE = 'Jordan Lee', '2026-12-08T04:30:00Z'

def add_comment(doc, com, target, text, cid):
    m = None
    for run in re.finditer(r'<w:r><w:t xml:space="preserve">([^<]*)</w:t></w:r>', doc):
        if target in html.unescape(run.group(1)):
            m = run; break
    assert m, target
    full = html.unescape(m.group(1)); i = full.index(target)
    r = lambda s: f'<w:r><w:t xml:space="preserve">{html.escape(s, quote=False)}</w:t></w:r>' if s else ''
    new = (r(full[:i]) + f'<w:commentRangeStart w:id="{cid}" />' + r(target) + f'<w:commentRangeEnd w:id="{cid}" />'
           + f'<w:r><w:rPr><w:rStyle w:val="CommentReference" /></w:rPr><w:commentReference w:id="{cid}" /></w:r>' + r(full[i+len(target):]))
    doc = doc[:m.start()] + new + doc[m.end():]
    c = (f'<w:comment w:id="{cid}" w:author="{AUTHOR}" w:date="{DATE}" w:initials="JL"><w:p><w:pPr><w:pStyle w:val="CommentText" /></w:pPr>'
         f'<w:r><w:rPr><w:rStyle w:val="CommentReference" /></w:rPr><w:annotationRef /></w:r><w:r><w:t xml:space="preserve">{html.escape(text, quote=False)}</w:t></w:r></w:p></w:comment>')
    com = com.replace('</w:comments>', c + '</w:comments>')
    return doc, com

doc, com = add_comment(doc, com, 'Fourier terms with an annual period',
    'Consider a semi-annual harmonic too: the winter peak looks sharper than a single sine wave allows.', 7001)
doc, com = add_comment(doc, com, '18% relative to the same period last year',
    'Is this adjusted for population growth? If not, please say so in the text.', 7002)
def add_change(doc, deleted, inserted, cid):
    """Replace `deleted` with `inserted` as a Word tracked change."""
    m = None
    for run in re.finditer(r'<w:r><w:t xml:space="preserve">([^<]*)</w:t></w:r>', doc):
        if deleted in html.unescape(run.group(1)):
            m = run; break
    assert m, deleted
    full = html.unescape(m.group(1)); i = full.index(deleted)
    esc = lambda s: html.escape(s, quote=False)
    r = lambda s: f'<w:r><w:t xml:space="preserve">{esc(s)}</w:t></w:r>' if s else ''
    new = (r(full[:i])
           + f'<w:del w:id="{cid}" w:author="{AUTHOR}" w:date="{DATE}"><w:r><w:delText xml:space="preserve">{esc(deleted)}</w:delText></w:r></w:del>'
           + f'<w:ins w:id="{cid + 1}" w:author="{AUTHOR}" w:date="{DATE}"><w:r><w:t xml:space="preserve">{esc(inserted)}</w:t></w:r></w:ins>'
           + r(full[i+len(deleted):]))
    return doc[:m.start()] + new + doc[m.end():]

# A tracked change, which comes back as a suggested edit.
doc = add_change(doc, 'very little headroom', 'limited headroom', 7101)
# Reviewer edits an exported thread's body in Word (appends a note).
old = 'Agree — the metro sites at least.</w:t></w:r>'
assert old in com
if '--edit-existing' in sys.argv:
  com = com.replace(old, old + '<w:r><w:br /></w:r><w:r><w:br /></w:r><w:r><w:t xml:space="preserve">Jordan: list the six metropolitan health services in an appendix.</w:t></w:r>')
files['word/document.xml'] = doc.encode(); files['word/comments.xml'] = com.encode()
with zipfile.ZipFile(dst, 'w', zipfile.ZIP_DEFLATED) as out:
    for n in z.namelist(): out.writestr(n, files[n])
print('wrote', dst)
