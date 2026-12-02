import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

export const COMMENTS_ROUTE = '/__viewport/comments';
export const COMMENT_IMAGES_DIR = 'comment-images';
const COMMENT_IMAGES_ROUTE = `/__viewport/${COMMENT_IMAGES_DIR}/`;
const MAX_BODY_BYTES = 24 * 1024 * 1024;
const MAX_TEXT_LENGTH = 10000;
export const MAX_COMMENT_IMAGES = 4;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const IMAGE_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };
const IMAGE_FILE = /^[a-z0-9-]+\.(png|jpg|webp|gif)$/;
const CONTENT_TYPES = Object.fromEntries(Object.entries(IMAGE_TYPES).map(([type, ext]) => [ext, type]));

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export async function readJsonObject(filePath) {
  let raw;
  try {
    raw = await fs.readFile(filePath, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return {};
    throw err;
  }
  if (!raw.trim()) return {};
  let data;
  try {
    data = JSON.parse(raw);
  } catch (err) {
    throw new HttpError(409, `${path.basename(filePath)} is not valid JSON, fix it first: ${err.message}`);
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new HttpError(409, `${path.basename(filePath)} must hold an object keyed by artboard id`);
  }
  return data;
}

export async function writeJsonObject(filePath, data) {
  const tmpPath = `${filePath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(tmpPath, `${JSON.stringify(data, null, 2)}\n`);
  await fs.rename(tmpPath, filePath);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new HttpError(413, 'Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        reject(new HttpError(400, 'Request body must be JSON'));
      }
    });
    req.on('error', reject);
  });
}

function requireArtboardId(body) {
  if (typeof body.artboardId !== 'string' || !body.artboardId.trim()) {
    throw new HttpError(400, 'artboardId is required');
  }
  return body.artboardId;
}

function requireText(value, { allowEmpty = false } = {}) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text && !allowEmpty) throw new HttpError(400, 'text is required');
  if (text.length > MAX_TEXT_LENGTH) throw new HttpError(400, `text is longer than ${MAX_TEXT_LENGTH} characters`);
  return text;
}

function createCommentId() {
  return `c-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`;
}

function optionalAuthor(value) {
  const by = typeof value === 'string' ? value.trim().slice(0, 40) : '';
  return by ? { by } : {};
}

function savedImagePaths(value) {
  if (!Array.isArray(value)) return [];
  return value.filter((entry) => typeof entry === 'string' && IMAGE_FILE.test(path.basename(entry))).map((entry) => `${COMMENT_IMAGES_DIR}/${path.basename(entry)}`);
}

export function addComment(data, body) {
  const artboardId = requireArtboardId(body);
  const images = savedImagePaths(body.images);
  const text = requireText(body.text, { allowEmpty: images.length > 0 });
  const comment = { id: createCommentId(), text, at: new Date().toISOString(), resolved: false, ...(images.length ? { images } : {}), ...optionalAuthor(body.by) };
  data[artboardId] = [...(Array.isArray(data[artboardId]) ? data[artboardId] : []), comment];
  return comment;
}

export function updateComment(data, body) {
  const artboardId = requireArtboardId(body);
  const comment = (Array.isArray(data[artboardId]) ? data[artboardId] : []).find((entry) => entry?.id === body.id);
  if (!comment) throw new HttpError(404, `No comment ${body.id} on ${artboardId}`);
  if (body.text !== undefined) comment.text = requireText(body.text);
  if (body.resolved !== undefined) comment.resolved = Boolean(body.resolved);
  return comment;
}

function decodeImage(dataUrl) {
  const match = typeof dataUrl === 'string' ? /^data:(image\/[a-z+.-]+);base64,(.+)$/s.exec(dataUrl) : null;
  if (!match) throw new HttpError(400, 'images must be base64 data URLs');
  const ext = IMAGE_TYPES[match[1]];
  if (!ext) throw new HttpError(415, `Unsupported image type ${match[1]} (use PNG, JPEG, WebP or GIF)`);
  const bytes = Buffer.from(match[2], 'base64');
  if (bytes.length > MAX_IMAGE_BYTES) throw new HttpError(413, `Image is larger than ${MAX_IMAGE_BYTES / 1024 / 1024} MB`);
  return { ext, bytes };
}

async function saveImages(imagesDir, dataUrls) {
  if (dataUrls === undefined) return [];
  if (!Array.isArray(dataUrls)) throw new HttpError(400, 'images must be an array');
  if (dataUrls.length > MAX_COMMENT_IMAGES) throw new HttpError(400, `Up to ${MAX_COMMENT_IMAGES} images per comment`);
  const decoded = dataUrls.map(decodeImage);
  await fs.mkdir(imagesDir, { recursive: true });
  const names = [];
  for (const { ext, bytes } of decoded) {
    const name = `${Date.now().toString(36)}-${randomBytes(4).toString('hex')}.${ext}`;
    await fs.writeFile(path.join(imagesDir, name), bytes);
    names.push(name);
  }
  return names;
}

async function sendImage(imagesDir, route, res) {
  const name = decodeURIComponent(route.slice(route.indexOf(COMMENT_IMAGES_ROUTE) + COMMENT_IMAGES_ROUTE.length));
  if (!IMAGE_FILE.test(name)) throw new HttpError(404, 'No such image');
  let bytes;
  try {
    bytes = await fs.readFile(path.join(imagesDir, name));
  } catch (err) {
    if (err.code === 'ENOENT') throw new HttpError(404, 'No such image');
    throw err;
  }
  res.statusCode = 200;
  res.setHeader('Content-Type', CONTENT_TYPES[path.extname(name).slice(1)]);
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  res.end(bytes);
}

function sendJson(res, status, payload) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(payload));
}

export function createCommentsMiddleware(commentsPath) {
  const imagesDir = path.join(path.dirname(commentsPath), COMMENT_IMAGES_DIR);
  let queue = Promise.resolve();
  const serialized = (task) => {
    const run = queue.then(task, task);
    queue = run.catch(() => {});
    return run;
  };

  async function handleComments(req, res) {
    if (req.method === 'GET') {
      sendJson(res, 200, await readJsonObject(commentsPath));
      return;
    }
    if (req.method !== 'POST' && req.method !== 'PATCH') throw new HttpError(405, 'Use GET, POST or PATCH');
    const body = await readBody(req);
    if (req.method === 'POST') {
      requireArtboardId(body);
      body.images = await saveImages(imagesDir, body.images);
    }
    else delete body.images;
    const comment = await serialized(async () => {
      const data = await readJsonObject(commentsPath);
      const changed = req.method === 'POST' ? addComment(data, body) : updateComment(data, body);
      await writeJsonObject(commentsPath, data);
      return changed;
    });
    sendJson(res, req.method === 'POST' ? 201 : 200, comment);
  }

  return async (req, res, next) => {
    const route = (req.url || '').split('?')[0];
    if (route.includes(COMMENT_IMAGES_ROUTE) && req.method === 'GET') {
      try {
        await sendImage(imagesDir, route, res);
      } catch (err) {
        sendJson(res, err.status || 500, { error: err.message });
      }
      return;
    }
    if (!route.endsWith(COMMENTS_ROUTE)) {
      next();
      return;
    }
    try {
      await handleComments(req, res);
    } catch (err) {
      sendJson(res, err.status || 500, { error: err.message });
    }
  };
}
