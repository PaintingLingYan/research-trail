import './test-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadSSHAliases, sshConfigAliases } from '../lib/ssh-aliases.mjs';

const appRoot = fileURLToPath(new URL('..', import.meta.url));

async function fixture(t) {
  const directory = await mkdtemp(path.join(tmpdir(), 'research-trail-release-test-'));
  t.after(async () => {
    const resolved = await realpath(directory);
    const temp = await realpath(tmpdir());
    assert.equal(path.dirname(resolved), temp);
    assert.ok(path.basename(resolved).startsWith('research-trail-release-test-'));
    await rm(resolved, { recursive: true, force: true });
  });
  return directory;
}

test('SSH aliases merge configured names with concrete Host entries and reflect config changes', async t => {
  const configFile = path.join(await fixture(t), 'ssh-config');
  const source = [
    '# Host ignored', '  Host demo-gpu-01 "demo gpu" *.cluster !excluded # comment',
    '    HostName internal.invalid', 'Match host ignored', 'hOsT=demo-gpu-02 demo-gpu-01',
  ].join('\r\n');
  await writeFile(configFile, source);
  assert.deepEqual(sshConfigAliases(source), ['demo-gpu-01', 'demo-gpu-02']);
  const configured = ' demo-gpu-01, workstation, *, user@example, -option ';
  assert.deepEqual(loadSSHAliases({ configFile, configured }), ['demo-gpu-01', 'workstation', 'demo-gpu-02']);
  await writeFile(configFile, 'Host replacement\n');
  assert.deepEqual(loadSSHAliases({ configFile, configured }), ['demo-gpu-01', 'workstation', 'replacement']);
  assert.deepEqual(loadSSHAliases({ configFile: configFile + '.missing', configured }), ['demo-gpu-01', 'workstation']);
});

test('skill installer derives paths from the installed app and writes only into its destination', async t => {
  const directory = await fixture(t);
  const destination = path.join(directory, '技能 安装');
  const installer = path.join(appRoot, 'scripts', 'install-skill.mjs');
  const sourceBindings = path.join(appRoot, 'skills', 'research-trail-sync', 'references', 'local-bindings.md');
  const original = await readFile(sourceBindings, 'utf8');
  const command = () => execFileSync(process.execPath, [installer, '--dest', destination], { cwd: directory, encoding: 'utf8' });
  assert.match(command(), /研迹同步技能已安装/);
  const installed = path.join(destination, 'references', 'local-bindings.md');
  const portableRoot = (await realpath(appRoot)).split(path.sep).join('/');
  assert.ok((await readFile(installed, 'utf8')).includes('Application directory (RESEARCH_TRAIL_DIR): ' + portableRoot));
  assert.match(await readFile(path.join(destination, 'SKILL.md'), 'utf8'), /name: research-trail-sync/);
  await writeFile(installed, 'stale bindings');
  command();
  assert.ok((await readFile(installed, 'utf8')).includes(portableRoot));
  assert.equal(await readFile(sourceBindings, 'utf8'), original);
});

test('launcher files select the bundled runtime first and resolve scripts relative to themselves', async () => {
  for (const [name, script] of [['启动研迹', 'launch'], ['停止研迹', 'stop']]) {
    const source = await readFile(path.join(appRoot, name + '.bat'), 'utf8');
    assert.ok(source.startsWith('@echo off\r\nchcp 65001 >nul\r\n'));
    assert.ok(!source.replaceAll('\r\n', '').includes('\n'));
    assert.ok(source.includes('if exist "%~dp0runtime\\node.exe" set "NODE=%~dp0runtime\\node.exe"'));
    assert.ok(source.includes('"%NODE%" "%~dp0scripts\\' + script + '.mjs"'));
    assert.match(source, /nodejs\.org/);
  }
  for (const [name, script] of [['start', 'launch'], ['stop', 'stop']]) {
    const source = await readFile(path.join(appRoot, name + '.sh'), 'utf8');
    assert.match(source, /^#!\/bin\/sh\n/);
    assert.ok(source.includes('exec node "$app_dir/scripts/' + script + '.mjs"'));
    assert.match(source, /nodejs\.org/);
  }
});
