"""Build word-tracked-changes.docx: a DOCX laid out the way Word writes reviewer
edits (w:ins/w:del), comment ranges, and a threaded reply (commentsExtended.xml).

    quarto pandoc any.md -o base.docx   # supplies styles and package parts
    python3 build-word-tracked-changes.py base.docx word-tracked-changes.docx
    quarto pandoc word-tracked-changes.docx --track-changes=all -t json \
      | python3 -m json.tool --indent 1 > word-tracked-changes.json
"""
import zipfile, sys, re
src, out = sys.argv[1], sys.argv[2]
W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml" xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml"'
def r(t): return f'<w:r><w:t xml:space="preserve">{t}</w:t></w:r>'
def d(t, i): return f'<w:del w:id="{i}" w:author="Rev" w:date="2026-02-01T00:00:00Z"><w:r><w:delText xml:space="preserve">{t}</w:delText></w:r></w:del>'
def ins(t, i): return f'<w:ins w:id="{i}" w:author="Rev" w:date="2026-02-01T00:00:00Z"><w:r><w:t xml:space="preserve">{t}</w:t></w:r></w:ins>'
def cs(i): return f'<w:commentRangeStart w:id="{i}"/>'
def ce(i): return f'<w:commentRangeEnd w:id="{i}"/><w:r><w:commentReference w:id="{i}"/></w:r>'
paras = [
 # 1: replacement inside commented text
 r('Alpha ') + cs(1) + r('the quick brown ') + d('fox', 101) + ins('cat', 102) + r(' jumps') + ce(1) + r(' over the dog.'),
 # 2: whole commented passage deleted (markers inside the deletion)
 r('Beta ') + f'<w:del w:id="103" w:author="Rev" w:date="2026-02-01T00:00:00Z"><w:r><w:delText xml:space="preserve">some </w:delText></w:r>{cs(2)}<w:r><w:delText xml:space="preserve">plain words</w:delText></w:r>{ce(2).replace("<w:r>","<w:r>",1)}</w:del>' + r(' here.'),
 # 3: insertion right next to the comment, comment 4 with a reply 5 on the same range
 r('Gamma ') + ins('new ', 104) + cs(4) + cs(5) + r('shared range') + ce(4) + ce(5) + r(' ends.'),
]
body = ''.join(f'<w:p w14:paraId="0000000{n}">{p}</w:p>' for n, p in enumerate(paras, 1))
doc = f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document {W}><w:body>{body}<w:sectPr/></w:body></w:document>'
def com(i, a, t, pid): return f'<w:comment w:id="{i}" w:author="{a}" w:date="2026-01-01T00:00:00Z" w:initials="X"><w:p w14:paraId="{pid}"><w:r><w:annotationRef/></w:r><w:r><w:t>{t}</w:t></w:r></w:p></w:comment>'
comments = f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:comments {W}>' + com(1,'Ann','Check animal','1000000A') + com(2,'Bob','Wordy','1000000B') + com(4,'Cy','Is this shared?','1000000C') + com(5,'Dee','Yes, it is.','1000000D') + '</w:comments>'
ext = f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w15:commentsEx {W}><w15:commentEx w15:paraId="1000000A" w15:done="0"/><w15:commentEx w15:paraId="1000000B" w15:done="0"/><w15:commentEx w15:paraId="1000000C" w15:done="0"/><w15:commentEx w15:paraId="1000000D" w15:paraIdParent="1000000C" w15:done="0"/></w15:commentsEx>'
zin = zipfile.ZipFile(src); zout = zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED)
for item in zin.infolist():
    data = zin.read(item.filename)
    if item.filename == 'word/document.xml': data = doc.encode()
    elif item.filename == 'word/comments.xml': data = comments.encode()
    elif item.filename == 'word/_rels/document.xml.rels':
        data = data.decode().replace('</Relationships>', '<Relationship Id="rIdCx" Type="http://schemas.microsoft.com/office/2011/relationships/commentsExtended" Target="commentsExtended.xml"/></Relationships>').encode()
    elif item.filename == '[Content_Types].xml':
        data = data.decode().replace('</Types>', '<Override PartName="/word/commentsExtended.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.commentsExtended+xml"/></Types>').encode()
    zout.writestr(item, data)
zout.writestr('word/commentsExtended.xml', ext)
zout.close()
