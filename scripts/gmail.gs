// Runs in your own Google account and hands the agent only the mail sent to addresses it made up for creators, like
// you+spam-1a2b3c4d5e@gmail.com. The Mac never gets a key to your mailbox, and gmail.json limits this script to reading.
// `pnpm reels setup mail` fills in the two values below and puts the result on your clipboard.
const SECRET = '__SECRET__';
const ADDRESS = /^__ADDRESS__$/;
const MAX_PDF = 10 * 1024 * 1024;

function doPost(e) {
  const reply = (x) => ContentService.createTextOutput(JSON.stringify(x)).setMimeType(ContentService.MimeType.JSON);
  const { secret, to, seen = [] } = JSON.parse(e.postData.contents);
  if (secret !== SECRET || !ADDRESS.test(to)) return reply({ error: 'refused' });
  const found = Gmail.Users.Messages.list('me', { q: `to:${to}`, includeSpamTrash: true, maxResults: 50 }).messages || [];
  // Newest first, so the oldest new one is at the end. One at a time keeps the answer small.
  for (const { id } of found.filter((m) => !seen.includes(m.id)).reverse()) {
    const mail = read(id, to);
    if (mail) return reply({ mail: [mail] });
  }
  return reply({ mail: [] });
}

// Google returns the bytes themselves here, and base64 in some versions of the service.
const bytes = (data) => (typeof data === 'string' ? Utilities.base64DecodeWebSafe(data) : data);

function read(id, to) {
  const { internalDate, payload } = Gmail.Users.Messages.get('me', id);
  const header = (name) => payload.headers.filter((h) => h.name.toLowerCase() === name).map((h) => h.value).join(', ');
  // Search is fuzzy, so the address has to be in the mail itself.
  if (!['to', 'cc', 'delivered-to'].some((name) => header(name).toLowerCase().includes(to))) return null;
  const parts = [];
  const walk = (part) => (part.parts ? part.parts.forEach(walk) : parts.push(part));
  walk(payload);
  const body = (type) => parts.filter((p) => p.mimeType === type && !p.filename && p.body.data).map((p) => Utilities.newBlob(bytes(p.body.data)).getDataAsString('UTF-8')).join('\n').slice(0, 500000);
  const pdfs = parts.filter((p) => p.filename && p.body.attachmentId && p.body.size < MAX_PDF && (p.mimeType === 'application/pdf' || /\.pdf$/i.test(p.filename))).slice(0, 2)
    .map((p) => Utilities.base64Encode(bytes(Gmail.Users.Messages.Attachments.get('me', id, p.body.attachmentId).data)));
  return { id, at: Number(internalDate), from: header('from'), subject: header('subject'), html: body('text/html'), text: body('text/plain'), pdfs };
}
