'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const http = require('node:http');
const path = require('node:path');
const { test } = require('node:test');
const { gzipSync } = require('node:zlib');

test('the API serves requests and survives malformed compressed input', { timeout: 30000 }, async (t) => {
    const env = { ...process.env, RunningLocal: 'true' };
    delete env.AzureBlobStoreConnectionString;
    delete env.ApplicationInsightsInstrumentationKey;
    const server = spawn(process.execPath, ['-r', 'ts-node/register', 'index.js', 'local-start'], {
        cwd: path.join(__dirname, '..'),
        env,
        stdio: ['ignore', 'pipe', 'pipe']
    });
    t.after(async () => {
        if (server.exitCode === null && server.signalCode === null) {
            const exited = once(server, 'exit');
            server.kill();
            await exited;
        }
    });
    const base = await new Promise((resolve, reject) => {
        let output = '';
        server.on('error', reject);
        server.on('exit', (code) => reject(new Error(`Server exited (${code}): ${output}`)));
        server.stderr.on('data', (data) => { output += data; });
        server.stdout.on('data', (data) => {
            output += data;
            const address = output.match(/Your server is listening on .+ \(http:\/\/(127\.0\.0\.1:\d+)\)/);
            if (address) resolve(`http://${address[1]}`);
        });
    });

    const home = await fetch(base);
    assert.equal(home.status, 200);
    await home.arrayBuffer();
    const preflight = await fetch(`${base}/builds/commandhelperjar`, {
        method: 'OPTIONS',
        headers: {
            Origin: 'https://methodscript.com',
            'Access-Control-Request-Method': 'GET'
        }
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), 'https://methodscript.com');

    // A padded gzip frame followed by junk exercises GHSA-27r3-jxmh-p828.
    const body = Buffer.concat([
        gzipSync(Buffer.from('{}')),
        Buffer.from([0]),
        Buffer.alloc(100 * 1024, 0x58)
    ]);
    await new Promise((resolve, reject) => {
        const request = http.request(`${base}/missing-test-route`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Content-Encoding': 'gzip',
                'Content-Length': body.length
            }
        }, (response) => {
            response.resume();
            response.on('end', resolve);
            response.on('error', reject);
        });
        request.on('error', reject);
        request.end(body);
    });
    const after = await fetch(base);
    assert.equal(after.status, 200);
    await after.arrayBuffer();
    assert.equal(server.exitCode, null);
});
