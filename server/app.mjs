import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { SCHEMA_VERSION } from './db.mjs';
import { applyCatalogUpdates, CURRENT_CATALOG_VERSION } from './seed.mjs';
import { checkRemoteUpdate, getAppVersion, getGitInfo } from './updater.mjs';
import {
  ValidationError,
  validateArchiveSearchParams,
  validateAutoImagesInput,
  validateBackupPayload,
  validateBikeInput,
  validateBikeSerialInput,
  validateImageLookupInput,
  validateOrderItemInput,
  validatePartInput,
  validateUpdatePackagePayload,
  validateUploadPayload,
  validateWebDetailsInput,
  validateWebSearchParams,
} from './validation.mjs';
import { createWebPartsService } from './webParts.mjs';

const MAX_BODY_BYTES = 256 * 1024;
const MAX_IMPORT_BODY_BYTES = 4 * 1024 * 1024;
const MAX_UPLOAD_BODY_BYTES = 4.5 * 1024 * 1024;
const UPLOAD_FILENAME_RE = /^\/uploads\/([a-f0-9-]{36}\.(jpg|png|webp))$/i;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
};

function setSecurityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'",
  );
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function readJsonBody(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;
    let settled = false;

    req.on('data', (chunk) => {
      if (settled) return;
      totalBytes += chunk.length;
      if (totalBytes > maxBytes) {
        settled = true;
        const err = new ValidationError('Anfrageinhalt ist zu groß.');
        err.statusCode = 413;
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      const raw = Buffer.concat(chunks).toString('utf8');
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new ValidationError('Ungültiges JSON-Format.'));
      }
    });

    req.on('error', () => {
      if (settled) return;
      settled = true;
      reject(new ValidationError('Fehler beim Lesen der Anfrage.'));
    });
  });
}

function safeDecodeSegment(segment) {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

function serveStaticFile(distDir, reqPath, method, res) {
  const resolvedDist = path.resolve(distDir);
  if (!fs.existsSync(resolvedDist)) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Frontend-Build nicht gefunden.');
    return;
  }

  let relativePath = reqPath === '/' ? 'index.html' : reqPath.replace(/^\/+/, '');
  try {
    relativePath = decodeURIComponent(relativePath);
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Ungültiger Pfad.');
    return;
  }

  let candidate = path.resolve(resolvedDist, relativePath);
  if (candidate !== resolvedDist && !candidate.startsWith(resolvedDist + path.sep)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Zugriff verweigert.');
    return;
  }

  if (!fs.existsSync(candidate) || fs.statSync(candidate).isDirectory()) {
    candidate = path.join(resolvedDist, 'index.html');
  }

  if (!fs.existsSync(candidate)) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Nicht gefunden.');
    return;
  }

  const ext = path.extname(candidate).toLowerCase();
  const mime = MIME_TYPES[ext] || 'application/octet-stream';
  const cacheControl =
    ext === '.html' ? 'no-store' : 'public, max-age=31536000, immutable';

  res.writeHead(200, {
    'Content-Type': mime,
    'Cache-Control': cacheControl,
  });
  if (method === 'HEAD') {
    res.end();
    return;
  }
  fs.createReadStream(candidate).pipe(res);
}

function serveUploadedFile(uploadsDir, reqPath, method, res) {
  if (!uploadsDir) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Nicht gefunden.');
    return;
  }
  const match = reqPath.match(UPLOAD_FILENAME_RE);
  if (!match) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Nicht gefunden.');
    return;
  }
  const fileName = match[1];
  const resolvedRoot = path.resolve(uploadsDir);
  const candidate = path.resolve(resolvedRoot, fileName);
  if (!candidate.startsWith(resolvedRoot + path.sep) || !fs.existsSync(candidate)) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Nicht gefunden.');
    return;
  }
  const ext = path.extname(candidate).toLowerCase();
  const mime = MIME_TYPES[ext] || 'application/octet-stream';
  res.writeHead(200, {
    'Content-Type': mime,
    'Cache-Control': 'public, max-age=31536000, immutable',
  });
  if (method === 'HEAD') {
    res.end();
    return;
  }
  fs.createReadStream(candidate).pipe(res);
}

function buildSystemStatus(db, rootDir) {
  const effectiveRoot = rootDir || process.cwd();
  const catalogVersion = db.getMeta('catalog_version') || '1.0.0';
  const schemaVersion = db.getMeta('schema_version') || SCHEMA_VERSION;
  const git = getGitInfo(effectiveRoot);
  return {
    appVersion: getAppVersion(effectiveRoot),
    schemaVersion,
    catalogVersion,
    latestCatalogVersion: CURRENT_CATALOG_VERSION,
    catalogUpdatePending: catalogVersion !== CURRENT_CATALOG_VERSION,
    git: {
      available: git.available,
      commit: git.commit || null,
      branch: git.branch,
    },
    updateHistory: db.listUpdateHistory(),
  };
}

function isPlaceholderOrEmptyImage(imageUrl) {
  return !imageUrl || String(imageUrl).startsWith('/images/parts/');
}

function matchesArchiveQuery(textList, q) {
  if (!q) return true;
  return textList.some((val) => String(val || '').toLowerCase().includes(q));
}

async function runWithConcurrency(items, concurrency, worker) {
  const results = new Array(items.length);
  let nextIdx = 0;
  async function runner() {
    while (nextIdx < items.length) {
      const current = nextIdx;
      nextIdx += 1;
      results[current] = await worker(items[current], current);
    }
  }
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, () => runner());
  await Promise.all(workers);
  return results;
}

export function createAppServer({
  db,
  distDir = null,
  serveStatic = false,
  uploadsDir = null,
  rootDir = null,
  webPartsService = null,
}) {
  const webService = webPartsService || createWebPartsService();
  const attemptedImagePartIds = new Set();

  return http.createServer(async (req, res) => {
    setSecurityHeaders(res);

    try {
      const method = req.method || 'GET';
      const url = new URL(req.url || '/', 'http://localhost');
      const pathname = url.pathname;

      if (pathname.startsWith('/uploads/') && (method === 'GET' || method === 'HEAD')) {
        serveUploadedFile(uploadsDir, pathname, method, res);
        return;
      }

      if (pathname.startsWith('/api/')) {
        if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
          if (req.headers['x-bike-archiv-request'] !== '1') {
            sendJson(res, 403, { error: 'Fehlender Sicherheits-Header.' });
            return;
          }
        }

        if (pathname === '/api/health' && method === 'GET') {
          sendJson(res, 200, {
            ok: true,
            appVersion: getAppVersion(rootDir || process.cwd()),
            schemaVersion: db.getMeta('schema_version') || SCHEMA_VERSION,
            catalogVersion: db.getMeta('catalog_version') || '1.0.0',
          });
          return;
        }

        if (pathname === '/api/system/status' && method === 'GET') {
          sendJson(res, 200, buildSystemStatus(db, rootDir));
          return;
        }

        if (pathname === '/api/system/check-update' && method === 'POST') {
          const result = await checkRemoteUpdate({ rootDir: rootDir || process.cwd() });
          sendJson(res, 200, result);
          return;
        }

        if (pathname === '/api/system/apply-update' && method === 'POST') {
          const body = await readJsonBody(req, MAX_IMPORT_BODY_BYTES);
          const mode = body?.mode;
          if (mode === 'catalog') {
            const result = applyCatalogUpdates(db, { force: Boolean(body.force) });
            sendJson(res, 200, {
              mode: 'catalog',
              result,
              bikes: db.listBikes(),
              parts: db.listParts(),
              orderItems: db.listOrderItems(),
              systemStatus: buildSystemStatus(db, rootDir),
            });
            return;
          }
          if (mode === 'package') {
            const validated = validateUpdatePackagePayload(body.package ?? body);
            const applied = db.applyIncrementalUpdate(validated);
            sendJson(res, 200, {
              mode: 'package',
              result: applied.summary,
              bikes: applied.bikes,
              parts: applied.parts,
              orderItems: applied.orderItems,
              systemStatus: buildSystemStatus(db, rootDir),
            });
            return;
          }
          throw new ValidationError('Ungültiger Update-Modus. Erlaubt sind „catalog“ oder „package“.');
        }

        if (pathname === '/api/uploads' && method === 'POST') {
          if (!uploadsDir) {
            throw new ValidationError('Upload-Verzeichnis ist nicht konfiguriert.');
          }
          const body = await readJsonBody(req, MAX_UPLOAD_BODY_BYTES);
          const { buffer, ext } = validateUploadPayload(body);
          fs.mkdirSync(uploadsDir, { recursive: true });
          const fileName = `${randomUUID()}.${ext}`;
          fs.writeFileSync(path.join(uploadsDir, fileName), buffer);
          sendJson(res, 201, { imageUrl: `/uploads/${fileName}` });
          return;
        }

        if (pathname === '/api/bootstrap' && method === 'GET') {
          sendJson(res, 200, {
            bikes: db.listBikes(),
            parts: db.listParts(),
            orderItems: db.listOrderItems(),
          });
          return;
        }

        if (pathname === '/api/import' && method === 'POST') {
          const body = await readJsonBody(req, MAX_IMPORT_BODY_BYTES);
          const validated = validateBackupPayload(body);
          const payload = db.replaceAllData(validated);
          sendJson(res, 200, payload);
          return;
        }

        if (pathname === '/api/bikes' && method === 'GET') {
          sendJson(res, 200, { bikes: db.listBikes() });
          return;
        }

        if (pathname === '/api/bikes' && method === 'POST') {
          const body = await readJsonBody(req);
          const input = validateBikeInput(body);
          const bike = db.createBike(input);
          sendJson(res, 201, { bike });
          return;
        }

        const bikeSerialMatch = pathname.match(/^\/api\/bikes\/([^/]+)\/serials$/);
        if (bikeSerialMatch && method === 'POST') {
          const bikeId = safeDecodeSegment(bikeSerialMatch[1]);
          if (!bikeId) {
            sendJson(res, 400, { error: 'Ungültige Fahrrad-ID.' });
            return;
          }
          const body = await readJsonBody(req);
          const input = validateBikeSerialInput(body);
          const serial = db.addBikeSerial(bikeId, input);
          if (!serial) {
            sendJson(res, 404, { error: 'Fahrrad nicht gefunden.' });
            return;
          }
          sendJson(res, 201, { serial });
          return;
        }

        const bikeSerialDeleteMatch = pathname.match(
          /^\/api\/bikes\/([^/]+)\/serials\/([^/]+)$/,
        );
        if (bikeSerialDeleteMatch && method === 'DELETE') {
          const bikeId = safeDecodeSegment(bikeSerialDeleteMatch[1]);
          const serialId = safeDecodeSegment(bikeSerialDeleteMatch[2]);
          if (!bikeId || !serialId) {
            sendJson(res, 400, { error: 'Ungültige ID.' });
            return;
          }
          const deleted = db.deleteBikeSerial(bikeId, serialId);
          if (!deleted) {
            sendJson(res, 404, { error: 'Seriennummer nicht gefunden.' });
            return;
          }
          sendJson(res, 200, { deleted: true });
          return;
        }

        const bikeMatch = pathname.match(/^\/api\/bikes\/([^/]+)$/);
        if (bikeMatch) {
          const bikeId = safeDecodeSegment(bikeMatch[1]);
          if (!bikeId) {
            sendJson(res, 400, { error: 'Ungültige Fahrrad-ID.' });
            return;
          }
          if (method === 'GET') {
            const bike = db.getBike(bikeId);
            if (!bike) {
              sendJson(res, 404, { error: 'Fahrrad nicht gefunden.' });
              return;
            }
            sendJson(res, 200, { bike });
            return;
          }
          if (method === 'PUT') {
            const body = await readJsonBody(req);
            const input = validateBikeInput(body);
            const bike = db.updateBike(bikeId, input);
            if (!bike) {
              sendJson(res, 404, { error: 'Fahrrad nicht gefunden.' });
              return;
            }
            sendJson(res, 200, { bike });
            return;
          }
          if (method === 'DELETE') {
            const deleted = db.deleteBike(bikeId);
            if (!deleted) {
              sendJson(res, 404, { error: 'Fahrrad nicht gefunden.' });
              return;
            }
            sendJson(res, 200, { deleted: true });
            return;
          }
        }

        if (pathname === '/api/parts' && method === 'GET') {
          sendJson(res, 200, { parts: db.listParts() });
          return;
        }

        if (pathname === '/api/parts' && method === 'POST') {
          const body = await readJsonBody(req);
          const input = validatePartInput(body);
          if (input.bikeId && !db.bikeExists(input.bikeId)) {
            sendJson(res, 400, { error: 'Das ausgewählte Fahrrad existiert nicht.' });
            return;
          }
          const part = db.createPart(input);
          sendJson(res, 201, { part });
          return;
        }

        if (pathname === '/api/parts/auto-images' && method === 'POST') {
          const body = await readJsonBody(req);
          const { partIds, limit, force } = validateAutoImagesInput(body);
          const allParts = db.listParts();
          const idSet = partIds ? new Set(partIds) : null;

          const eligibleParts = allParts.filter((part) => {
            if (idSet && !idSet.has(part.id)) return false;
            if (force) return true;
            return isPlaceholderOrEmptyImage(part.imageUrl) && !attemptedImagePartIds.has(part.id);
          });

          const batch = eligibleParts.slice(0, limit);
          const updatedParts = [];

          await runWithConcurrency(batch, 3, async (part) => {
            attemptedImagePartIds.add(part.id);
            try {
              const match = await webService.findBestPartImage({
                name: part.name,
                brand: part.brand,
                category: part.category,
                partNumber: part.partNumber,
                manufacturerUrl: part.manufacturerUrl,
              });
              if (!match?.imageUrl) return;
              const finalUrl = uploadsDir
                ? await webService.cacheRemoteImage(match.imageUrl, uploadsDir)
                : match.imageUrl;
              if (!finalUrl) return;
              const updated = db.updatePart(part.id, {
                name: part.name,
                brand: part.brand,
                category: part.category,
                subCategory: part.subCategory,
                partNumber: part.partNumber,
                quantity: part.quantity,
                specs: part.specs,
                structuredSpecs: part.structuredSpecs,
                manufacturerUrl: part.manufacturerUrl,
                imageUrl: finalUrl,
                catalogKey: part.catalogKey,
                serialNumber: part.serialNumber,
                status: part.status,
                bikeId: part.bikeId,
                notes: part.notes,
              });
              if (updated) {
                updatedParts.push(updated);
              }
            } catch {
              // Ignore single-part image lookup errors in batch mode
            }
          });

          const remainingCount = db.listParts().filter((part) => {
            if (idSet && !idSet.has(part.id)) return false;
            return isPlaceholderOrEmptyImage(part.imageUrl) && !attemptedImagePartIds.has(part.id);
          }).length;

          sendJson(res, 200, {
            parts: updatedParts,
            checkedCount: batch.length,
            updatedCount: updatedParts.length,
            remainingCount,
          });
          return;
        }

        const partFetchImageMatch = pathname.match(/^\/api\/parts\/([^/]+)\/fetch-image$/);
        if (partFetchImageMatch && method === 'POST') {
          const partId = safeDecodeSegment(partFetchImageMatch[1]);
          if (!partId) {
            sendJson(res, 400, { error: 'Ungültige Teile-ID.' });
            return;
          }
          const part = db.getPart(partId);
          if (!part) {
            sendJson(res, 404, { error: 'Teil nicht gefunden.' });
            return;
          }
          const body = await readJsonBody(req);
          const force = Boolean(body?.force);

          if (!force && part.imageUrl && !isPlaceholderOrEmptyImage(part.imageUrl)) {
            sendJson(res, 200, { part, updated: false, source: null });
            return;
          }

          attemptedImagePartIds.add(part.id);
          const match = await webService.findBestPartImage({
            name: part.name,
            brand: part.brand,
            category: part.category,
            partNumber: part.partNumber,
            manufacturerUrl: part.manufacturerUrl,
          });

          if (!match?.imageUrl) {
            sendJson(res, 200, { part, updated: false, source: null });
            return;
          }

          const finalUrl = uploadsDir
            ? await webService.cacheRemoteImage(match.imageUrl, uploadsDir)
            : match.imageUrl;

          if (!finalUrl) {
            sendJson(res, 200, { part, updated: false, source: null });
            return;
          }

          const updatedPart = db.updatePart(part.id, {
            name: part.name,
            brand: part.brand,
            category: part.category,
            subCategory: part.subCategory,
            partNumber: part.partNumber,
            quantity: part.quantity,
            specs: part.specs,
            structuredSpecs: part.structuredSpecs,
            manufacturerUrl: part.manufacturerUrl,
            imageUrl: finalUrl,
            catalogKey: part.catalogKey,
            serialNumber: part.serialNumber,
            status: part.status,
            bikeId: part.bikeId,
            notes: part.notes,
          });

          sendJson(res, 200, {
            part: updatedPart || part,
            updated: true,
            source: match.source || null,
          });
          return;
        }

        const partMatch = pathname.match(/^\/api\/parts\/([^/]+)$/);
        if (partMatch) {
          const partId = safeDecodeSegment(partMatch[1]);
          if (!partId) {
            sendJson(res, 400, { error: 'Ungültige Teile-ID.' });
            return;
          }
          if (method === 'GET') {
            const part = db.getPart(partId);
            if (!part) {
              sendJson(res, 404, { error: 'Teil nicht gefunden.' });
              return;
            }
            sendJson(res, 200, { part });
            return;
          }
          if (method === 'PUT') {
            const body = await readJsonBody(req);
            const input = validatePartInput(body);
            if (input.bikeId && !db.bikeExists(input.bikeId)) {
              sendJson(res, 400, { error: 'Das ausgewählte Fahrrad existiert nicht.' });
              return;
            }
            const part = db.updatePart(partId, input);
            if (!part) {
              sendJson(res, 404, { error: 'Teil nicht gefunden.' });
              return;
            }
            sendJson(res, 200, { part });
            return;
          }
          if (method === 'DELETE') {
            const deleted = db.deletePart(partId);
            if (!deleted) {
              sendJson(res, 404, { error: 'Teil nicht gefunden.' });
              return;
            }
            sendJson(res, 200, { deleted: true });
            return;
          }
        }

        if (pathname === '/api/orders' && method === 'GET') {
          sendJson(res, 200, { orderItems: db.listOrderItems() });
          return;
        }

        if (pathname === '/api/orders' && method === 'POST') {
          const body = await readJsonBody(req);
          const input = validateOrderItemInput(body);
          if (input.bikeId && !db.bikeExists(input.bikeId)) {
            sendJson(res, 400, { error: 'Das ausgewählte Fahrrad existiert nicht.' });
            return;
          }
          if (input.partId && !db.partExists(input.partId)) {
            input.partId = null;
          }
          const orderItem = db.createOrderItem(input);
          sendJson(res, 201, { orderItem });
          return;
        }

        const receiveMatch = pathname.match(/^\/api\/orders\/([^/]+)\/receive-to-stock$/);
        if (receiveMatch && method === 'POST') {
          const orderId = safeDecodeSegment(receiveMatch[1]);
          if (!orderId) {
            sendJson(res, 400, { error: 'Ungültige Bestell-ID.' });
            return;
          }
          const result = db.receiveOrderItemToStock(orderId);
          if (!result) {
            sendJson(res, 404, { error: 'Bestellposten nicht gefunden.' });
            return;
          }
          sendJson(res, 200, result);
          return;
        }

        const orderMatch = pathname.match(/^\/api\/orders\/([^/]+)$/);
        if (orderMatch) {
          const orderId = safeDecodeSegment(orderMatch[1]);
          if (!orderId) {
            sendJson(res, 400, { error: 'Ungültige Bestell-ID.' });
            return;
          }
          if (method === 'PUT') {
            const body = await readJsonBody(req);
            const input = validateOrderItemInput(body);
            if (input.bikeId && !db.bikeExists(input.bikeId)) {
              sendJson(res, 400, { error: 'Das ausgewählte Fahrrad existiert nicht.' });
              return;
            }
            if (input.partId && !db.partExists(input.partId)) {
              input.partId = null;
            }
            const orderItem = db.updateOrderItem(orderId, input);
            if (!orderItem) {
              sendJson(res, 404, { error: 'Bestellposten nicht gefunden.' });
              return;
            }
            sendJson(res, 200, { orderItem });
            return;
          }
          if (method === 'DELETE') {
            const deleted = db.deleteOrderItem(orderId);
            if (!deleted) {
              sendJson(res, 404, { error: 'Bestellposten nicht gefunden.' });
              return;
            }
            sendJson(res, 200, { deleted: true });
            return;
          }
        }

        if (pathname === '/api/search/archive' && method === 'GET') {
          const { query, category } = validateArchiveSearchParams(url.searchParams);
          const q = query.trim().toLowerCase();

          const allBikes = db.listBikes();
          const allParts = db.listParts();
          const allOrders = db.listOrderItems();

          const bikes =
            category !== 'all' && !q
              ? []
              : allBikes.filter((b) =>
                  matchesArchiveQuery(
                    [
                      b.name,
                      b.brand,
                      b.model,
                      b.category,
                      b.frameSize,
                      b.wheelSize,
                      b.color,
                      b.serialNumber,
                      b.notes,
                      ...(b.serials || []).flatMap((s) => [s.label, s.serialNumber, s.notes]),
                    ],
                    q,
                  ),
                );

          const parts = allParts.filter((p) => {
            if (category !== 'all' && p.category !== category) return false;
            return matchesArchiveQuery(
              [
                p.name,
                p.brand,
                p.category,
                p.subCategory,
                p.partNumber,
                p.specs,
                p.serialNumber,
                p.bikeName,
                p.notes,
                ...(p.structuredSpecs || []).flatMap((s) => [s.label, s.value]),
              ],
              q,
            );
          });

          const orderItems = allOrders.filter((o) => {
            if (category !== 'all' && o.category !== category) return false;
            return matchesArchiveQuery(
              [o.name, o.brand, o.category, o.bikeName, o.notes, o.shopUrl],
              q,
            );
          });

          sendJson(res, 200, { query, bikes, parts, orderItems });
          return;
        }

        if (pathname === '/api/search/web' && method === 'GET') {
          const { query, category, limit } = validateWebSearchParams(url.searchParams);
          const result = await webService.searchWebParts({ query, category, limit });
          sendJson(res, 200, result);
          return;
        }

        if (pathname === '/api/search/web/details' && method === 'POST') {
          const body = await readJsonBody(req);
          const { url: targetUrl, fallback } = validateWebDetailsInput(body);
          const item = await webService.fetchWebPartDetails({ url: targetUrl, fallback });
          sendJson(res, 200, { item });
          return;
        }

        if (pathname === '/api/search/image' && method === 'POST') {
          const body = await readJsonBody(req);
          const input = validateImageLookupInput(body);
          const match = await webService.findBestPartImage(input);
          if (!match?.imageUrl) {
            sendJson(res, 200, { imageUrl: '', source: null });
            return;
          }
          const finalUrl = uploadsDir
            ? await webService.cacheRemoteImage(match.imageUrl, uploadsDir)
            : match.imageUrl;
          sendJson(res, 200, { imageUrl: finalUrl || '', source: match.source || null });
          return;
        }

        sendJson(res, 404, { error: 'API-Endpunkt nicht gefunden.' });
        return;
      }

      if (serveStatic && distDir && (method === 'GET' || method === 'HEAD')) {
        serveStaticFile(distDir, pathname, method, res);
        return;
      }

      sendJson(res, 404, { error: 'Nicht gefunden.' });
    } catch (err) {
      if (err instanceof ValidationError) {
        sendJson(res, err.statusCode || 400, { error: err.message });
        return;
      }
      sendJson(res, 500, { error: 'Interner Serverfehler' });
    }
  });
}
