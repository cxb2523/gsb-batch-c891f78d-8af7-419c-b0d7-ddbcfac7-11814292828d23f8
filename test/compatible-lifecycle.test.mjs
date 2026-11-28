import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { activeFfmpegProcesses, sendCompatibleMedia } from '../src/media/media-compat.mjs';

const require = createRequire(import.meta.url);
let ffmpeg = process.env.TVBOX_FFMPEG;
try {
  ffmpeg ||= require.resolve('@ffmpeg-installer/win32-x64/ffmpeg.exe');
} catch {}

function alive(child) {
  return child.exitCode === null && child.signalCode === null;
}

async function waitFor(predicate, { timeout = 15_000, interval = 50 } = {}) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await delay(interval);
  }
  return predicate();
}

// Serve a real file over throttled HTTP ranges so FFmpeg keeps its upstream connection busy while we test.
function originServer(bytes, { bytesPerSecond = 120 * 1024 } = {}) {
  const active = new Set();
  const server = createServer(async (req, res) => {
    const match = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
    const start = Number(match?.[1] ?? 0);
    const end = Math.min(Number(match?.[2] || bytes.length - 1), bytes.length - 1);
    res.writeHead(match ? 206 : 200, {
      'Content-Length': end - start + 1,
      'Accept-Ranges': 'bytes',
      ...(match ? { 'Content-Range': `bytes ${start}-${end}/${bytes.length}` } : {}),
    });
    active.add(res);
    const pause = (chunk.length / bytesPerSecond) * 1000;
    try {
      for (let offset = start; offset <= end && !res.destroyed; offset += chunk.length) {
        res.write(bytes.subarray(offset, Math.min(offset + chunk.length, end + 1)));
        await delay(pause);
      }
      if (!res.destroyed) res.end();
    } catch {
      // Client went away.
    } finally {
      active.delete(res);
    }
  });
  return { server, active };
}

const chunk = Buffer.alloc(8 * 1024);

test('client disconnect terminates the FFmpeg child and releases its upstream read', { skip: !ffmpeg }, async t => {
  const folder = await mkdtemp(join(tmpdir(), 'tvbox-lifecycle-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const input = join(folder, 'source.mkv');
  const generated = spawnSync(
    ffmpeg,
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=640x360:rate=15',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=48000',
      '-t',
      '90',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-crf',
      '30',
      '-c:a',
      'eac3',
      '-y',
      input,
    ],
    { windowsHide: true },
  );
  assert.equal(generated.status, 0, generated.stderr.toString());
  const bytes = await readFile(input);

  const origin = originServer(bytes);
  origin.server.listen(0, '127.0.0.1');
  await once(origin.server, 'listening');
  t.after(() => {
    origin.server.closeAllConnections();
    origin.server.close();
  });
  const originUrl = 'http://127.0.0.1:' + origin.server.address().port + '/input';

  const controller = new AbortController();
  const mediaServer = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]);
    res.once('close', () => controller.abort());
    try {
      await sendCompatibleMedia(
        originUrl,
        0,
        { video: 'h264', audio: 'aac', subtitles: [] },
        signal,
        res,
        url.searchParams.get('session') ?? undefined,
      );
    } catch {
      if (!res.destroyed && !res.headersSent) res.writeHead(502).end();
      else if (!res.destroyed) res.destroy();
    }
  });
  mediaServer.listen(0, '127.0.0.1');
  await once(mediaServer, 'listening');
  t.after(() => {
    mediaServer.closeAllConnections();
    mediaServer.close();
  });
  const mediaUrl = 'http://127.0.0.1:' + mediaServer.address().port + '/media?session=teardown';

  const client = new AbortController();
  const response = await fetch(mediaUrl, { signal: client.signal });
  assert.equal(response.status, 200);
  const reader = response.body.getReader();
  const first = await reader.read();
  assert.equal(first.done, false, 'the conversion produces output before teardown');
  assert.equal(origin.active.size > 0, true, 'FFmpeg is actively reading upstream');
  assert.equal(activeFfmpegProcesses.size, 1);

  client.abort();
  await reader.cancel().catch(() => {});
  assert.equal(
    await waitFor(() => activeFfmpegProcesses.size === 0),
    true,
    'no FFmpeg process survives the client disconnect',
  );
  assert.equal(await waitFor(() => origin.active.size === 0), true, 'the upstream response is closed');
  controller.abort();
});

test(
  'a replacement request for the same session stops the previous FFmpeg before starting',
  { skip: !ffmpeg },
  async t => {
    const folder = await mkdtemp(join(tmpdir(), 'tvbox-replace-'));
    t.after(() => rm(folder, { recursive: true, force: true }));
    const input = join(folder, 'source.mkv');
    const generated = spawnSync(
      ffmpeg,
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        'testsrc2=size=640x360:rate=15',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:sample_rate=48000',
        '-t',
        '90',
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-crf',
        '30',
        '-c:a',
        'eac3',
        '-y',
        input,
      ],
      { windowsHide: true },
    );
    assert.equal(generated.status, 0, generated.stderr.toString());
    const bytes = await readFile(input);

    const origin = originServer(bytes);
    origin.server.listen(0, '127.0.0.1');
    await once(origin.server, 'listening');
    t.after(() => {
      origin.server.closeAllConnections();
      origin.server.close();
    });
    const originUrl = 'http://127.0.0.1:' + origin.server.address().port + '/input';

    const controllers = new Set();
    const mediaServer = createServer(async (req, res) => {
      const url = new URL(req.url, 'http://localhost');
      const controller = new AbortController();
      controllers.add(controller);
      res.once('close', () => {
        controller.abort();
        controllers.delete(controller);
      });
      try {
        await sendCompatibleMedia(
          originUrl,
          0,
          { video: 'h264', audio: 'aac', subtitles: [] },
          controller.signal,
          res,
          url.searchParams.get('session') ?? undefined,
        );
      } catch {
        if (!res.destroyed && !res.headersSent) res.writeHead(502).end();
        else if (!res.destroyed) res.destroy();
      }
    });
    mediaServer.listen(0, '127.0.0.1');
    await once(mediaServer, 'listening');
    t.after(() => {
      for (const controller of controllers) controller.abort();
      mediaServer.closeAllConnections();
      mediaServer.close();
    });
    const base = 'http://127.0.0.1:' + mediaServer.address().port + '/media?session=replace';

    const firstClient = new AbortController();
    const first = await fetch(base + '&start=0', { signal: firstClient.signal });
    assert.equal(first.status, 200);
    const firstReader = first.body.getReader();
    await firstReader.read();
    assert.equal(await waitFor(() => activeFfmpegProcesses.size === 1), true);
    const previous = [...activeFfmpegProcesses][0];
    assert.equal(alive(previous), true);

    const secondClient = new AbortController();
    const second = await fetch(base + '&start=30', { signal: secondClient.signal });
    assert.equal(second.status, 200);
    const secondReader = second.body.getReader();
    await secondReader.read();
    // The superseded conversion must have been terminated; only the replacement remains.
    assert.equal(await waitFor(() => !alive(previous)), true, 'the previous FFmpeg exits on replacement');
    assert.equal(await waitFor(() => activeFfmpegProcesses.size === 1), true, 'one replacement process remains alive');
    const replacement = [...activeFfmpegProcesses][0];
    assert.notEqual(replacement, previous);
    assert.equal(alive(replacement), true);

    secondClient.abort();
    firstClient.abort();
    await secondReader.cancel().catch(() => {});
    await firstReader.cancel().catch(() => {});
    assert.equal(await waitFor(() => activeFfmpegProcesses.size === 0), true, 'teardown leaves no orphan process');
  },
);
