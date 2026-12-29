const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');
const { createAssetDocumentsRouter } = require('../src/modules/assets/asset-documents.routes');
const { createAssetDocumentsService } = require('../src/modules/assets/asset-documents.service');
const { assetReference, documentMetadata, validateAssetFile, documentId, maxAssetFileBytes } = require('../src/modules/assets/asset-documents.validation');
const { errorHandler } = require('../src/middleware/error.middleware');
const reference = { accnt: 'LMV', subcode: 54, mjCode: 100 };
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6yV8AAAAASUVORK5CYII=', 'base64');
const metadata = { documentType: 'ASSET_IMAGE', documentName: 'Asset photo', documentNo: null, issueDate: null, expiryDate: null, remarks: null };
const uploadFile = (name = 'photo.png', buffer = png) => ({ originalname: name, buffer, size: buffer.length, mimetype: 'text/plain' });
function dependencies() {
 const calls = { put: [], insert: [], remove: [], download: [] };
 const repository = {
  exists: async ref => JSON.stringify(ref) === JSON.stringify(reference),
  insert: async (ref, fields, file, key, user) => { calls.insert.push({ ref, fields, file, key, user }); return { ...ref, ...fields, documentId: '9007199254740993', fileName: file.fileName, filePath: key, fileSize: file.size }; },
  list: async () => [], find: async () => undefined,
 };
 const storage = { prefix: ref => `fleeton/assets/${ref.accnt}/${ref.subcode}/${ref.mjCode}/`,
  put: async (key, file) => { calls.put.push({ key, file }); return { key, versionId: 'v1' }; },
  remove: async object => { calls.remove.push(object); },
  download: async (key, name) => { calls.download.push({ key, name }); return 'https://example.invalid/private-download'; },
 };
 return { calls, repository, storage, service: createAssetDocumentsService(repository, () => storage) };
}
async function start(t, service) {
 const original = process.env.JWT_SECRET;
 process.env.JWT_SECRET = 'test-only-asset-upload-secret-with-32-bytes';
 t.after(() => { if (original === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = original; });
 const token = jwt.sign({ userId: 'USR001' }, process.env.JWT_SECRET, { algorithm: 'HS256', subject: 'USR001', issuer: 'fleeton', audience: 'fleeton-web', expiresIn: 300 });
 const app = express();
 app.use('/api/v1/assets/:accnt/:subcode/:mjCode/documents', createAssetDocumentsRouter(service));
 app.use(errorHandler);
 const server = app.listen(0, '127.0.0.1');
 await new Promise(resolve => server.once('listening', resolve));
 t.after(() => new Promise(resolve => server.close(resolve)));
 return { token, url: `http://127.0.0.1:${server.address().port}/api/v1/assets/LMV/54/100/documents` };
}
function form(fields = {}, file = png, name = 'photo.png') {
 const value = new FormData();
 for (const [key, content] of Object.entries({ documentType: 'ASSET_IMAGE', documentName: 'Asset photo', ...fields })) value.append(key, content);
 value.append('file', new Blob([file], { type: 'application/octet-stream' }), name);
 return value;
}

test('asset reference, document types, SQL lengths and chronological dates are validated', () => {
 assert.deepEqual(assetReference({ accnt: ' lmv ', subcode: '54', mjCode: '100' }), reference);
 assert.equal(documentId('9007199254740993'), '9007199254740993');
 for (const value of ['0', '-1', '9223372036854775808']) assert.throws(() => documentId(value));
 for (const fields of [
  { documentType: 'INVALID' }, { documentName: 'x'.repeat(201) }, { documentNo: 'x'.repeat(101) },
  { createdBy: 'SADMIN' }, { filePath: 'untrusted' }, { issueDate: '2026-02-30' },
  { issueDate: '2026-01-02', expiryDate: '2026-01-01' }, { documentName: ['a', 'b'] },
 ]) assert.throws(() => documentMetadata({ documentType: 'ASSET_IMAGE', documentName: 'Photo', ...fields }));
 assert.equal(documentMetadata({ documentType: 'INSURANCE', documentName: 'Policy', issueDate: '2026-01-01', expiryDate: '2026-01-01' }).expiryDate, '2026-01-01');
});

test('file contents determine MIME type and extension; forged extensions and non-image asset photos reject', async () => {
 const file = await validateAssetFile(uploadFile('../../photo.png'), 'ASSET_IMAGE');
 assert.equal(file.fileName, 'photo.png'); assert.equal(file.mime, 'image/png'); assert.equal(file.extension, '.png');
 await assert.rejects(validateAssetFile(uploadFile('photo.pdf'), 'OTHER'), error => error.status === 415);
 await assert.rejects(validateAssetFile(uploadFile('test.txt', Buffer.from('hello')), 'OTHER'), error => error.status === 415);
 await assert.rejects(validateAssetFile(undefined, 'OTHER'), error => error.status === 400);
 await assert.rejects(validateAssetFile(uploadFile('policy.pdf', Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF')), 'ASSET_IMAGE'), error => error.status === 415);
});

test('upload checks the complete asset identity and writes metadata only after a successful B3 upload', async () => {
 const deps = dependencies();
 const row = await deps.service.upload(reference, metadata, uploadFile(), 'USR001');
 assert.equal(row.documentId, '9007199254740993');
 assert.match(row.filePath, /^fleeton\/assets\/LMV\/54\/100\/[a-f0-9-]+\.png$/);
 assert.equal(deps.calls.put.length, 1); assert.equal(deps.calls.insert.length, 1);
 assert.equal(deps.calls.insert[0].user, 'USR001'); assert.equal(deps.calls.insert[0].file.size, png.length);
 assert.equal(deps.calls.remove.length, 0);
 await assert.rejects(deps.service.upload({ ...reference, mjCode: 101 }, metadata, uploadFile(), 'USR001'), error => error.status === 404);
 assert.equal(deps.calls.put.length, 1);
});

test('storage failures never insert metadata; failed inserts remove the exact object version', async () => {
 const deps = dependencies();
 deps.storage.put = async () => { throw new Error('private storage error'); };
 await assert.rejects(deps.service.upload(reference, metadata, uploadFile(), 'USR001'), error => error.status === 502 && !error.message.includes('private storage'));
 assert.equal(deps.calls.insert.length, 0);
 const failed = dependencies();
 failed.repository.insert = async () => { throw new Error('database unavailable'); };
 await assert.rejects(failed.service.upload(reference, metadata, uploadFile(), 'USR001'), error => error.status === 500);
 assert.deepEqual(failed.calls.remove, [{ key: failed.calls.put[0].key, versionId: 'v1' }]);
});

test('downloads are scoped to the full asset key and cannot sign arbitrary storage paths', async () => {
 const deps = dependencies();
 await assert.rejects(deps.service.download(reference, '1'), error => error.status === 404);
 deps.repository.find = async (ref, id) => { assert.deepEqual(ref, reference); return { documentId: id, fileName: 'photo.png', filePath: 'other-app/private.png' }; };
 await assert.rejects(deps.service.download(reference, '1'), error => error.status === 409);
 assert.equal(deps.calls.download.length, 0);
 deps.repository.find = async () => ({ documentId: '1', fileName: 'photo.png', filePath: 'fleeton/assets/LMV/54/100/file.png' });
 const result = await deps.service.download(reference, '1');
 assert.equal(result.expiresIn, 300); assert.equal(deps.calls.download.length, 1);
});

test('HTTP upload requires a login token, handles all supported fields and uses token CreatedBy', async t => {
 const deps = dependencies(); const { token, url } = await start(t, deps.service);
 const unauthorized = await fetch(url, { method: 'POST', body: form() });
 assert.equal(unauthorized.status, 401); assert.equal(deps.calls.put.length, 0);
 const response = await fetch(url, { method: 'POST', headers: { Authorization: 'Bearer ' + token }, body: form({ documentNo: 'DOC-1', issueDate: '2026-01-01', expiryDate: '2027-01-01', remarks: 'Photo note' }) });
 assert.equal(response.status, 201, JSON.stringify(await response.clone().json()));
 assert.equal(response.headers.get('Cache-Control'), 'no-store');
 const body = await response.json(); assert.equal(body.document.documentId, '9007199254740993'); assert.equal(deps.calls.insert[0].user, 'USR001');
 const list = await fetch(url, { headers: { Authorization: 'Bearer ' + token } });
 assert.deepEqual((await list.json()).documents, []);
 const missing = await fetch(url + '/1/download', { headers: { Authorization: 'Bearer ' + token } });
 assert.equal(missing.status, 404);
});

test('HTTP rejects spoofed metadata, duplicate file fields and files over 10 MiB', async t => {
 const deps = dependencies(); const { token, url } = await start(t, deps.service);
 const headers = { Authorization: 'Bearer ' + token };
 const spoof = await fetch(url, { method: 'POST', headers, body: form({ createdBy: 'SADMIN' }) });
 assert.equal(spoof.status, 400); assert.equal(deps.calls.put.length, 0);
 const duplicate = form(); duplicate.append('file', new Blob([png]), 'second.png');
 assert.equal((await fetch(url, { method: 'POST', headers, body: duplicate })).status, 400);
 const large = await fetch(url, { method: 'POST', headers, body: form({}, Buffer.alloc(maxAssetFileBytes + 1)) });
 assert.equal(large.status, 413); assert.equal(deps.calls.put.length, 0);
});


test('B3 blocks user files when the shared prefix is public and always removes the empty privacy probe', async t => {
 const { S3Client, PutObjectCommand, DeleteObjectCommand } = require('@aws-sdk/client-s3');
 const { createB3Storage } = require('../src/core/b3-storage');
 const configured = { B3_BUCKET: 'test-bucket', B3_ENDPOINT: 'https://storage.example.invalid', B3_REGION: 'us-east-1', B3_ACCESS_KEY_ID: 'test-key', B3_SECRET_ACCESS_KEY: 'test-secret', B3_ROOT_FOLDER: 'fleeton' };
 const previous = Object.fromEntries(Object.keys(configured).map(key => [key, process.env[key]]));
 Object.assign(process.env, configured);
 t.after(() => { for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } });
 const commands = [];
 t.mock.method(S3Client.prototype, 'send', async command => { commands.push(command); return { VersionId: 'version-1' }; });
 const network = t.mock.method(globalThis, 'fetch', async () => new Response('', { status: 200 }));
 const storage = createB3Storage();
 const file = await validateAssetFile(uploadFile(), 'ASSET_IMAGE');
 const key = storage.prefix(reference) + 'file.png';
 await assert.rejects(storage.put(key, file), error => error.status === 503);
 assert.equal(commands.length, 2);
 assert.ok(commands[0] instanceof PutObjectCommand);
 assert.ok(commands[0].input.Key.includes('/_privacy-check/'));
 assert.equal(commands[0].input.ContentLength, 0);
 assert.ok(commands[1] instanceof DeleteObjectCommand);
 assert.equal(commands[1].input.VersionId, 'version-1');
 assert.ok(commands.every(command => command.input.Key !== key));
 network.mock.mockImplementation(async () => new Response('', { status: 403 }));
 const object = await storage.put(key, file);
 assert.equal(object.key, key);
 assert.equal(commands.at(-1).input.ACL, 'private');
 assert.equal(commands.at(-1).input.ContentType, 'image/png');
 const link = new URL(await storage.download(key, 'photo.png'));
 assert.equal(link.searchParams.get('X-Amz-Expires'), '300');
});

test('repository writes parameterized asset metadata and preserves bigint document IDs', async t => {
 const database = require('../src/core/database/mssql.connection');
 const { assetDocumentsRepository } = require('../src/modules/assets/asset-documents.repository');
 const bindings = new Map(); let sqlText;
 const row = { documentId: '9007199254740993' };
 t.mock.method(database, 'getMssqlPool', async () => ({ request: () => ({
  input(name, type, value) { bindings.set(name, value); return this; },
  async query(text) { sqlText = text; return { recordset: [row] }; },
 }) }));
 const file = await validateAssetFile(uploadFile(), 'ASSET_IMAGE');
 assert.equal(await assetDocumentsRepository.insert(reference, { ...metadata, documentName: "Driver's photo" }, file, 'fleeton/assets/LMV/54/100/file.png', 'USR001'), row);
 assert.equal(bindings.get('Accnt'), 'LMV'); assert.equal(bindings.get('Subcode'), 54); assert.equal(bindings.get('MjCode'), 100);
 assert.equal(bindings.get('CreatedBy'), 'USR001'); assert.equal(bindings.get('FileSize'), png.length);
 assert.equal(bindings.get('DocumentName'), "Driver's photo");
 assert.ok(!sqlText.includes("Driver's photo"));
 assert.match(sqlText, /INSERT INTO Assets\.AssetDocuments/);
 assert.match(sqlText, /MjCode=@MjCode/);
 assert.match(sqlText, /CONVERT\(varchar\(20\), INSERTED\.DocumentId\)/);
});

test('shared photo removal requires authentication and cannot remove compliance documents', async t => {
 const deps=dependencies(); const removed=[];
 deps.repository.deactivateImage=async (...args)=>removed.push(args);
 deps.repository.find=async (ref,id)=>JSON.stringify(ref)===JSON.stringify(reference)&&id==='8'?{...reference,...metadata,documentId:'8',fileName:'photo.png'}:id==='9'?{...metadata,documentType:'INSURANCE'}:undefined;
 const {token,url}=await start(t,deps.service);
 assert.equal((await fetch(url+'/8',{method:'DELETE'})).status,401);
 assert.equal((await fetch(url+'/9',{method:'DELETE',headers:{Authorization:'Bearer '+token}})).status,404);
 assert.equal((await fetch(url+'/8',{method:'DELETE',headers:{Authorization:'Bearer '+token}})).status,200);
 assert.deepEqual(removed,[[reference,'8','USR001']]);
 assert.equal(deps.calls.remove.length,0);
});

test('photo soft-removal SQL is parameterized and scoped to the complete asset identity',async t=>{
 const database=require('../src/core/database/mssql.connection');
 const {assetDocumentsRepository}=require('../src/modules/assets/asset-documents.repository');
 const bindings=new Map();let sqlText='';
 t.mock.method(database,'getMssqlPool',async()=>({request:()=>({input(name,type,value){bindings.set(name,value);return this},async query(text){sqlText=text;return {recordset:[]}}})}));
 await assetDocumentsRepository.deactivateImage(reference,'9007199254740993','USR001');
 for(const [name,value] of [['Accnt','LMV'],['Subcode',54],['MjCode',100],['DocumentId','9007199254740993'],['UserId','USR001']])assert.equal(bindings.get(name),value);
 assert.match(sqlText,/Accnt=@Accnt AND Subcode=@Subcode AND MjCode=@MjCode/);
 assert.match(sqlText,/DocumentType='ASSET_IMAGE'/);
 assert.match(sqlText,/IsActive=0/);
});
