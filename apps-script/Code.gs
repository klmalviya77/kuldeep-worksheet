const SUPABASE_URL = 'https://wbmufzaxerqtnbqdwerc.supabase.co';
const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6IndibXVmemF4ZXJxdG5icWR3ZXJjIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTY0MDA2NDQsImV4cCI6MjExMTk3NjY0NH0.7Js68QaJhBzcAbhBOCNnJRQvUBs0OEX5-ShgWTJuXO0';
const ROOT_FOLDER_NAME = 'Kuldeep Quotes';

function jsonOut(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function verifySupabaseUser(token) {
  if (!token) return false;
  var res = UrlFetchApp.fetch(SUPABASE_URL + '/auth/v1/user', {
    method: 'get',
    muteHttpExceptions: true,
    headers: {
      Authorization: 'Bearer ' + token,
      apikey: SUPABASE_ANON_KEY
    }
  });
  return res.getResponseCode() === 200;
}

function getOrCreateFolder(parent, name) {
  var safeName = String(name || 'No site').trim() || 'No site';
  var iter = parent.getFoldersByName(safeName);
  if (iter.hasNext()) return iter.next();
  return parent.createFolder(safeName);
}

function doGet() {
  return jsonOut({
    ok: true,
    service: "Kuldeep's Worksheet Drive Uploader"
  });
}

function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) {
      return jsonOut({ ok: false, error: 'Empty request body.' });
    }

    var body = JSON.parse(e.postData.contents);

    // 1. Check Supabase login
    if (!verifySupabaseUser(body.token)) {
      return jsonOut({ ok: false, error: 'Unauthorized: invalid or expired login token.' });
    }

    // 2. Delete action (moves file to Drive Trash)
    if (body.action === 'delete') {
      if (!body.fileId) {
        return jsonOut({ ok: false, error: 'Missing fileId.' });
      }
      DriveApp.getFileById(String(body.fileId)).setTrashed(true);
      return jsonOut({ ok: true });
    }

    // 3. Upload action
    if (!body.base64) {
      return jsonOut({ ok: false, error: 'Missing PDF base64 data.' });
    }

    var filename = String(body.filename || 'document.pdf').trim() || 'document.pdf';
    if (!/\.pdf$/i.test(filename)) filename += '.pdf';

    var bytes = Utilities.base64Decode(body.base64);
    var blob = Utilities.newBlob(bytes, 'application/pdf', filename);

    // Kuldeep Quotes -> <Site Name>
    var rootFolder = getOrCreateFolder(DriveApp.getRootFolder(), ROOT_FOLDER_NAME);
    var siteFolder = getOrCreateFolder(rootFolder, body.site || 'No site');

    // Creates a private file (Only you)
    var file = siteFolder.createFile(blob);
    file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);


    return jsonOut({
      ok: true,
      id: file.getId(),
      url: file.getUrl(),
      name: file.getName()
    });
  } catch (err) {
    return jsonOut({
      ok: false,
      error: err && err.message ? err.message : String(err)
    });
  }
}
