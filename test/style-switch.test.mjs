// Style switching tests for dsh-wish-mode v0.2.0. No network, no real model.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import {
  apply, STYLE_GUIDES, DEFAULT_STYLE, SECTION_NAME, SECTION_ORDER, SECTION_RETIREMENT,
  parseStyleChoice, buildCompilerPrompt, buildKickoff,
} from '../index.js';

class FakePrompt {
  constructor() { this.registrations = []; this.seq = 0; }
  section(definition) {
    if (!definition || typeof definition.text !== 'string' || definition.text.length === 0) throw new TypeError('section text must be a non-empty string');
    if (!Number.isFinite(definition.order)) throw new TypeError('section order must be finite');
    const registration = { id: ++this.seq, definition, disposed: false };
    this.registrations.push(registration);
    return () => {
      if (registration.disposed) return;
      registration.disposed = true;
      const index = this.registrations.indexOf(registration);
      if (index >= 0) this.registrations.splice(index, 1);
    };
  }
  get active() { return this.registrations[this.registrations.length - 1]; }
  get activeCount() { return this.registrations.length; }
}

class FakeCommands {
  constructor() { this.definitions = new Map(); }
  register(definition) {
    this.definitions.set(definition.name, definition);
    return () => { if (this.definitions.get(definition.name) === definition) this.definitions.delete(definition.name); };
  }
  get(name) { return this.definitions.get(name); }
}

class FakeHost {
  constructor() { this.commands = new FakeCommands(); this.warnings = []; this.logger = { warn: (...parts) => { this.warnings.push(parts.join(' ')); } }; }
  effect(execute, label) {
    assert.equal(typeof label, 'string');
    const disposers = [];
    for (const disposer of execute()) { assert.equal(typeof disposer, 'function'); disposers.push(disposer); }
    return () => { for (const disposer of disposers.splice(0).reverse()) disposer(); };
  }
}

function makeAgent() {
  const prompt = new FakePrompt();
  return {
    ctx: { systemPrompt: prompt },
    followups: [],
    followupError: undefined,
    followup(message) { if (this.followupError) throw this.followupError; this.followups.push(message); },
  };
}

function setup() {
  const host = new FakeHost();
  apply(host);
  const wish = host.commands.get('wish');
  const style = host.commands.get('wish-style');
  assert.ok(wish, 'apply() must register /wish');
  assert.ok(style, 'apply() must register /wish-style');
  return {
    host,
    invokeWish: (agent, rawInput, attachments = []) => wish.handler({ agent, rawInput, attachments, signal: new AbortController().signal }),
    invokeStyle: (agent, rawInput) => style.handler({ agent, rawInput, attachments: [], signal: new AbortController().signal }),
  };
}

function open(invokeWish, agent, wish = '我想做一个记录浇花日期的小工具') {
  const result = invokeWish(agent, wish);
  assert.equal(result.kind, 'success', JSON.stringify(result));
  return result;
}

function loadClientModule(warn = () => {}) {
  let loaded;
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8');
  vm.runInNewContext(source, {
    window: { __ModuleLoader__: { load(definition) { loaded = definition; } } },
    console: { warn },
  }, { filename: 'client.js' });
  assert.ok(loaded, 'client module must call window.__ModuleLoader__.load');
  return loaded;
}

function makeClientContext(remoteExecute) {
  const contributions = new Map();
  const effects = [];
  const ctx = {
    effect(execute, label) {
      assert.equal(typeof label, 'string');
      const dispose = execute();
      effects.push(dispose);
      return dispose;
    },
    commandUi: {
      register(contribution) {
        assert.ok(!contributions.has(contribution.name), 'duplicate contribution ' + contribution.name);
        contributions.set(contribution.name, contribution);
        return () => { contributions.delete(contribution.name); };
      },
    },
    remote: { commands: { execute: remoteExecute } },
  };
  return { ctx, contributions, effects };
}

test('style choices: two explicit styles, plain is the default, parser is narrow and case-insensitive', () => {
  assert.equal(DEFAULT_STYLE, 'plain');
  assert.deepEqual(Object.keys(STYLE_GUIDES), ['plain', 'pro']);
  assert.equal(STYLE_GUIDES.plain.label, '非常大白话模式');
  assert.equal(STYLE_GUIDES.pro.label, '专业模式');
  assert.equal(STYLE_GUIDES.plain.command, '/大白话');
  assert.equal(STYLE_GUIDES.pro.command, '/专业');
  for (const raw of ['pro', 'PRO', ' Pro ', 'professional', '专业', '专业模式']) assert.equal(parseStyleChoice(raw), 'pro', raw);
  for (const raw of ['plain', 'PLAIN', ' plain ', '白话', '大白话', '非常大白话', '大白话模式', '非常大白话模式']) assert.equal(parseStyleChoice(raw), 'plain', raw);
  for (const raw of ['', '  ', 'pro max', '专业一点', 'plain!', undefined, null, 42, {}]) assert.equal(parseStyleChoice(raw), undefined, String(raw));
  assert.throws(() => buildCompilerPrompt('x', Date.now(), 'unknown'), RangeError);
  assert.throws(() => buildKickoff('x', { style: 'unknown' }), RangeError);
});

test('style guides state distinct, checkable rules for plain language and professional replies', () => {
  const plain = STYLE_GUIDES.plain.rules;
  for (const phrase of [
    '# 当前说话风格：非常大白话模式', '第一句先给结论', '日常词和短句', '尽量不用专业词、缩写和行话', '当场用「就是……」或生活里的比方解释', '少说客套话、空话和重复的话', '不要用专业模式的写法', '每一轮都保持这个大白话风格',
  ]) assert.ok(plain.includes(phrase), 'plain missing: ' + phrase);
  const pro = STYLE_GUIDES.pro.rules;
  for (const phrase of [
    '# 当前说话风格：专业模式', '用词准确', '结构严谨', '园艺行话或缩写', '第一次出现时都要用一句简短白话说明它是什么、在这里有什么用', '不要只解释最显眼的标题词', '信息完整', '不省略影响判断的前提或限制', '句子保持紧凑、直截了当', '不把推测写成事实', '发送前自查', '宁可少写一个次要细节，也不要留一个没解释的生词', '每一轮都保持专业',
  ]) assert.ok(pro.includes(phrase), 'pro missing: ' + phrase);
  assert.ok(!plain.includes('可以使用本领域准确的专业术语'));
  assert.ok(!pro.includes('尽量不用专业词、缩写和行话'));
});

test('prompt builders include only the active style; switching never rewrites the wish', () => {
  const wish = '用 {{name}} 做一个浇水提醒，保留 §code§。';
  const at = new Date(2026, 0, 2, 3, 4, 5).getTime();
  const plainPrompt = buildCompilerPrompt(wish, at);
  const proPrompt = buildCompilerPrompt(wish, at, 'pro');
  assert.ok(plainPrompt.startsWith('# 许愿模式'));
  assert.ok(plainPrompt.includes(STYLE_GUIDES.plain.rules));
  assert.ok(!plainPrompt.includes(STYLE_GUIDES.pro.rules));
  assert.ok(proPrompt.includes(STYLE_GUIDES.pro.rules));
  assert.ok(!proPrompt.includes(STYLE_GUIDES.plain.rules));
  for (const prompt of [plainPrompt, proPrompt]) {
    assert.ok(prompt.includes(wish));
    assert.ok(prompt.includes('开启时间：2026-01-02 03:04:05'));
    assert.ok(prompt.includes('当前会话的许愿状态'));
    assert.ok(prompt.includes('先用 2~4 句符合当前风格的话复述愿望'));
  }
  assert.ok(plainPrompt.includes('- 当前说话风格：非常大白话模式'));
  assert.ok(plainPrompt.includes('要换风格就在输入框发 /专业'));
  assert.ok(proPrompt.includes('- 当前说话风格：专业模式'));
  assert.ok(proPrompt.includes('要换风格就在输入框发 /大白话'));
  const plainKickoff = buildKickoff(wish);
  const proKickoff = buildKickoff(wish, { style: 'pro' });
  assert.ok(plainKickoff.includes('当前说话风格：非常大白话模式'));
  assert.ok(plainKickoff.includes('先用 2~4 句大白话复述'));
  assert.ok(proKickoff.includes('当前说话风格：专业模式'));
  assert.ok(proKickoff.includes('先用 2~4 句符合专业模式的话复述'));
  for (const text of [plainKickoff, proKickoff]) {
    assert.ok(text.includes('原愿望：' + wish));
    assert.ok(text.includes('现在只做「澄清」，不要开工'));
    assert.ok(text.includes('按推荐来（你看着办）'));
  }
});

test('opening a wish defaults to very plain language in prompt, receipt, status and kickoff', () => {
  const { invokeWish, invokeStyle } = setup();
  const agent = makeAgent();
  const result = open(invokeWish, agent, '给爸妈做一个吃药提醒小工具');
  assert.ok(result.text.includes('当前说话风格：非常大白话模式（默认）'));
  const prompt = agent.ctx.systemPrompt;
  assert.equal(prompt.activeCount, 1);
  const reg = prompt.active;
  assert.equal(reg.definition.name, SECTION_NAME);
  assert.equal(reg.definition.order, SECTION_ORDER);
  assert.equal(reg.definition.interpolate, false);
  assert.equal(reg.definition.retirement, SECTION_RETIREMENT);
  assert.ok(reg.definition.text.includes(STYLE_GUIDES.plain.rules));
  assert.ok(!reg.definition.text.includes(STYLE_GUIDES.pro.rules));
  assert.ok(agent.followups[0].content[0].text.includes('当前说话风格：非常大白话模式'));
  assert.equal(agent.followups.length, 1);
  const status = invokeWish(agent, 'status');
  assert.ok(status.text.includes('当前说话风格：非常大白话模式（切换：/专业 · /大白话）'));
  assert.ok(invokeWish(agent, 'help').text.includes('当前说话风格：非常大白话模式'));
  // Asking to switch to the already active style is acknowledged without re-registering.
  const same = invokeStyle(agent, 'plain');
  assert.equal(same.kind, 'success');
  assert.ok(same.text.includes('本来就是非常大白话模式'));
  assert.equal(prompt.active, reg);
  assert.equal(agent.followups.length, 1);
});

test('switching plain -> pro swaps one prompt section, keeps the wish, wakes no model and reports the style', () => {
  const { invokeWish, invokeStyle } = setup();
  const agent = makeAgent();
  open(invokeWish, agent, '帮我比较两种通勤方案');
  const prompt = agent.ctx.systemPrompt;
  const before = prompt.active;
  const result = invokeStyle(agent, ' pro ');
  assert.equal(result.kind, 'success');
  assert.match(result.text, /已切换到专业模式/);
  assert.match(result.text, /准确、完整、条理严谨/);
  assert.equal(prompt.activeCount, 1);
  assert.notEqual(prompt.active, before);
  assert.equal(before.disposed, true);
  const text = prompt.active.definition.text;
  assert.ok(text.includes(STYLE_GUIDES.pro.rules));
  assert.ok(!text.includes(STYLE_GUIDES.plain.rules));
  assert.ok(text.includes('帮我比较两种通勤方案'));
  assert.ok(text.includes('当前说话风格：专业模式'));
  assert.equal(agent.followups.length, 1, 'style command must not add a kickoff or user message');
  assert.ok(invokeWish(agent, 'status').text.includes('当前说话风格：专业模式'));
  assert.ok(invokeWish(agent, 'help').text.includes('当前说话风格：专业模式'));
  // Same style again is a no-op, including the Chinese alias.
  const again = invokeStyle(agent, '专业');
  assert.equal(again.kind, 'success');
  assert.ok(again.text.includes('已经是专业模式'));
  assert.equal(prompt.active, prompt.registrations[0]);
  assert.equal(prompt.activeCount, 1);
  assert.equal(agent.followups.length, 1);
});

test('repeated round trips pro <-> plain stay single-section, dispose each old registration and apply immediately', () => {
  const { invokeWish, invokeStyle } = setup();
  const agent = makeAgent();
  open(invokeWish, agent, '规划一次两天一夜的短途旅行');
  const prompt = agent.ctx.systemPrompt;
  for (const [arg, expected, phrase] of [
    ['pro', 'pro', '已切换到专业模式'],
    ['plain', 'plain', '已切换到非常大白话模式'],
    ['专业模式', 'pro', '已切换到专业模式'],
    ['大白话', 'plain', '已切换到非常大白话模式'],
    ['professional', 'pro', '已切换到专业模式'],
  ]) {
    const previous = prompt.active;
    const result = invokeStyle(agent, arg);
    assert.equal(result.kind, 'success', arg + ': ' + JSON.stringify(result));
    assert.ok(result.text.includes(phrase), arg + ': ' + result.text);
    assert.equal(prompt.activeCount, 1, arg);
    assert.equal(previous.disposed, true, arg);
    assert.notEqual(prompt.active, previous, arg);
    const activeText = prompt.active.definition.text;
    assert.ok(activeText.includes(STYLE_GUIDES[expected].rules), arg);
    for (const other of Object.keys(STYLE_GUIDES)) {
      if (other !== expected) {
        assert.ok(!activeText.includes(STYLE_GUIDES[other].rules), arg + ' leaked ' + other);
      }
    }
    assert.equal(prompt.registrations.length, 1, arg);
    assert.equal(agent.followups.length, 1, arg);
    assert.ok(invokeWish(agent, '状态').text.includes('当前说话风格：' + STYLE_GUIDES[expected].label), arg);
  }
  // The only surviving registration is the latest one and the original wish text is intact.
  assert.ok(prompt.active.definition.text.includes('规划一次两天一夜的短途旅行'));
  assert.equal(prompt.registrations.filter(r => !r.disposed).length, 1);
});

test('/wish-style outside wish mode does not attach anything; unknown arguments are rejected without changing state', () => {
  const { invokeWish, invokeStyle } = setup();
  const inactive = makeAgent();
  const outside = invokeStyle(inactive, ' pro ');
  assert.equal(outside.kind, 'success');
  assert.ok(outside.text.includes('没有开启许愿模式'));
  assert.ok(outside.text.includes('/专业'));
  assert.ok(outside.text.includes('/大白话'));
  assert.equal(inactive.ctx.systemPrompt.activeCount, 0);
  assert.equal(inactive.followups.length, 0);
  assert.equal(inactive.ctx.systemPrompt.activeCount, 0);

  const agent = makeAgent();
  open(invokeWish, agent, '愿望不变');
  const before = agent.ctx.systemPrompt.active;
  for (const bad of ['', '   ', 'turbo', '更专业一点', '<script>']) {
    const result = invokeStyle(agent, bad);
    assert.equal(result.kind, 'error', JSON.stringify(bad));
    assert.ok(result.text.includes('没认出来'), bad);
    assert.ok(result.text.includes('/专业') && result.text.includes('/大白话'), bad);
    assert.equal(agent.ctx.systemPrompt.active, before, bad);
    assert.equal(before.disposed, false, bad);
    assert.equal(agent.followups.length, 1, bad);
  }
  const missing = agent.ctx.systemPrompt;
  void missing;
  const noInvocation = setup().invokeStyle(undefined, undefined);
  assert.equal(noInvocation.kind, 'success');
});

test('a failed or invalid style registration keeps the previous style live and usable', () => {
  const { invokeWish, invokeStyle, host } = setup();
  const agent = makeAgent();
  open(invokeWish, agent, '原风格要保留');
  const prompt = agent.ctx.systemPrompt;
  const original = prompt.active;
  const realSection = prompt.section.bind(prompt);

  prompt.section = () => { throw new Error('prompt registry offline'); };
  const failed = invokeStyle(agent, 'pro');
  assert.equal(failed.kind, 'error');
  assert.ok(failed.text.includes('没能切换到专业模式'));
  assert.ok(failed.text.includes('prompt registry offline'));
  assert.ok(failed.text.includes('现在仍是非常大白话模式'));
  assert.equal(prompt.active, original);
  assert.equal(prompt.activeCount, 1);
  assert.equal(original.disposed, false);
  assert.ok(prompt.active.definition.text.includes(STYLE_GUIDES.plain.rules));
  assert.ok(invokeWish(agent, 'status').text.includes('当前说话风格：非常大白话模式'));
  assert.equal(agent.followups.length, 1);

  prompt.section = () => null;
  const missingDisposer = invokeStyle(agent, ' pro ');
  assert.equal(missingDisposer.kind, 'error');
  assert.ok(missingDisposer.text.includes('没能切换到专业模式'));
  assert.ok(missingDisposer.text.includes('没有返回可用于关闭的句柄'));
  assert.ok(missingDisposer.text.includes('现在仍是非常大白话模式'));
  assert.equal(prompt.active, original);
  assert.equal(prompt.activeCount, 1);
  assert.equal(original.disposed, false);
  assert.equal(agent.followups.length, 1);

  prompt.section = realSection;
  const recovered = invokeStyle(agent, 'pro');
  assert.equal(recovered.kind, 'success');
  assert.equal(prompt.activeCount, 1);
  assert.equal(original.disposed, true);
  assert.ok(prompt.active.definition.text.includes(STYLE_GUIDES.pro.rules));

  // A missing systemPrompt channel is reported in Chinese, with no state drift.
  const savedPrompt = agent.ctx.systemPrompt;
  agent.ctx.systemPrompt = undefined;
  const noChannel = invokeStyle(agent, 'plain');
  assert.equal(noChannel.kind, 'error');
  assert.ok(noChannel.text.includes('现在仍是专业模式'));
  agent.ctx.systemPrompt = savedPrompt;
  assert.equal(savedPrompt.activeCount, 1);
  assert.ok(savedPrompt.active.definition.text.includes(STYLE_GUIDES.pro.rules));
  assert.deepEqual(host.warnings, []);
});

test('styles are isolated per agent, and closing or replacing one wish does not disturb another', () => {
  const { invokeWish, invokeStyle } = setup();
  const agentA = makeAgent();
  const agentB = makeAgent();
  open(invokeWish, agentA, 'A 的愿望');
  open(invokeWish, agentB, 'B 的愿望');
  const bOriginal = agentB.ctx.systemPrompt.active;
  assert.equal(invokeStyle(agentA, 'pro').kind, 'success');
  assert.ok(agentA.ctx.systemPrompt.active.definition.text.includes(STYLE_GUIDES.pro.rules));
  assert.equal(agentB.ctx.systemPrompt.active, bOriginal);
  assert.ok(agentB.ctx.systemPrompt.active.definition.text.includes(STYLE_GUIDES.plain.rules));
  assert.ok(invokeWish(agentB, 'status').text.includes('当前说话风格：非常大白话模式'));
  // B asking for a style it already has must not touch its registration or A.
  assert.ok(invokeStyle(agentB, 'plain').text.includes('本来就是非常大白话模式'));
  assert.equal(agentB.ctx.systemPrompt.active, bOriginal);
  assert.ok(agentA.ctx.systemPrompt.active.definition.text.includes(STYLE_GUIDES.pro.rules));
  // B switches independently; A remains professional.
  assert.ok(invokeStyle(agentB, 'pro').text.includes('已切换到专业模式'));
  assert.ok(agentB.ctx.systemPrompt.active.definition.text.includes(STYLE_GUIDES.pro.rules));
  assert.equal(agentB.ctx.systemPrompt.activeCount, 1);
  assert.ok(agentA.ctx.systemPrompt.active.definition.text.includes(STYLE_GUIDES.pro.rules));
  // Closing A leaves B's prompt and style untouched (unknown passive agents stay plain).
  const passive = makeAgent();
  assert.equal(passive.ctx.systemPrompt.activeCount, 0);
  assert.equal(invokeWish(agentA, 'off').kind, 'success');
  assert.equal(agentA.ctx.systemPrompt.activeCount, 0);
  assert.equal(agentB.ctx.systemPrompt.activeCount, 1);
  assert.ok(agentB.ctx.systemPrompt.active.definition.text.includes('B 的愿望'));
  assert.ok(agentB.ctx.systemPrompt.active.definition.text.includes(STYLE_GUIDES.pro.rules));
  assert.equal(agentB.followups.length, 1);
});

test('replacing a wish keeps the chosen style; /wish off clears it so the next opening is plain again', () => {
  const { invokeWish, invokeStyle } = setup();
  const agent = makeAgent();
  const prompt = agent.ctx.systemPrompt;
  open(invokeWish, agent, '旧愿望');
  assert.ok(invokeStyle(agent, 'pro').text.includes('已切换到专业模式'));
  const oldPro = prompt.active;
  const replaced = invokeWish(agent, '新愿望：替换后继续用专业模式');
  assert.equal(replaced.kind, 'success');
  assert.ok(replaced.text.includes('已换成新愿望'));
  assert.ok(replaced.text.includes('当前说话风格：专业模式（保持不变）'));
  assert.equal(prompt.activeCount, 1);
  assert.notEqual(prompt.active, oldPro);
  assert.equal(oldPro.disposed, true);
  assert.ok(prompt.active.definition.text.includes(STYLE_GUIDES.pro.rules));
  assert.ok(prompt.active.definition.text.includes('新愿望：替换后继续用专业模式'));
  assert.equal(agent.followups.length, 2);
  assert.ok(agent.followups[1].content[0].text.includes('当前说话风格：专业模式'));
  assert.ok(invokeWish(agent, 'status').text.includes('当前说话风格：专业模式'));

  const off = invokeWish(agent, 'off');
  assert.equal(off.kind, 'success');
  assert.ok(off.text.includes('说话风格设置也已清除'));
  assert.equal(prompt.activeCount, 0);
  const fresh = open(invokeWish, agent, '重新开启后的新愿望');
  assert.ok(fresh.text.includes('当前说话风格：非常大白话模式（默认）'));
  assert.ok(prompt.active.definition.text.includes(STYLE_GUIDES.plain.rules));
  assert.ok(!prompt.active.definition.text.includes(STYLE_GUIDES.pro.rules));
  assert.equal(agent.followups.length, 3, 'two openings and one replacement kickoff; style switches never wake the model');
});

test('client module registers exactly the two Chinese action commands and forwards to the host command', async () => {
  const warnings = [];
  const loaded = loadClientModule((...parts) => warnings.push(parts.join(' ')));
  assert.equal(loaded.id, 'dsh-wish-mode');
  assert.equal(typeof loaded.factory, 'function');
  const plugin = loaded.factory(() => { throw new Error('client module must not require any runtime packages'); });
  assert.deepEqual([...plugin.inject].sort(), ['commandUi', 'remote', 'remote.commands']);
  const executed = [];
  const { ctx, contributions, effects } = makeClientContext(async (...args) => {
    executed.push(args);
    return { ok: true, value: { result: { kind: 'success' } } };
  });
  plugin.apply(ctx);
  assert.deepEqual([...contributions.keys()], ['专业', '大白话']);
  for (const contribution of contributions.values()) {
    assert.equal(contribution.ui.kind, 'action');
    assert.equal(typeof contribution.label(), 'string');
    assert.ok(contribution.label().length > 0);
    assert.equal(typeof contribution.description(), 'string');
    assert.ok(contribution.description().length > 0);
    assert.equal(contribution.available({ sessionId: 'test-session' }), true);
  }
  contributions.get('专业').ui.run({ sessionId: 'session-123' });
  contributions.get('大白话').ui.run({ sessionId: 'session-123' });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(JSON.parse(JSON.stringify(executed)), [
    ['session-123', '/wish-style pro', []],
    ['session-123', '/wish-style plain', []],
  ]);
  assert.deepEqual(warnings, []);
  for (const dispose of effects.reverse()) dispose();
  assert.equal(contributions.size, 0);
  assert.equal(executed.length, 2, 'disposing contributions must not replays commands');
});

test('browser /专业 and /大白话 actions actually drive the host style switcher and nothing else', async () => {
  const { invokeWish, invokeStyle } = setup();
  const agent = makeAgent();
  open(invokeWish, agent, '通过中文短指令切换');
  const prompt = agent.ctx.systemPrompt;
  const executed = [];
  const loaded = loadClientModule();
  const plugin = loaded.factory();
  const { ctx, contributions } = makeClientContext(async (sessionId, line, attachments) => {
    executed.push({ sessionId, line, attachments });
    assert.equal(sessionId, 's-1');
    assert.equal(attachments.length, 0);
    assert.ok(line.startsWith('/wish-style '));
    const result = invokeStyle(agent, line.slice('/wish-style'.length));
    return { ok: true, value: { result } };
  });
  plugin.apply(ctx);
  contributions.get('专业').ui.run({ sessionId: 's-1' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(executed[0].line, '/wish-style pro');
  assert.ok(prompt.active.definition.text.includes(STYLE_GUIDES.pro.rules));
  assert.ok(!prompt.active.definition.text.includes(STYLE_GUIDES.plain.rules));
  assert.equal(prompt.activeCount, 1);
  assert.equal(agent.followups.length, 1);
  contributions.get('大白话').ui.run({ sessionId: 's-1' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(executed[1].line, '/wish-style plain');
  assert.ok(prompt.active.definition.text.includes(STYLE_GUIDES.plain.rules));
  assert.ok(!prompt.active.definition.text.includes(STYLE_GUIDES.pro.rules));
  assert.equal(prompt.activeCount, 1);
  assert.equal(agent.followups.length, 1);
  assert.equal(executed.length, 2);
});

test('client forwarding reports missing sessions and transport failures safely without throwing', async () => {
  const warnings = [];
  const calls = [];
  const { ctx, contributions } = makeClientContext(async (...args) => {
    calls.push(args);
    if (args[0] === 'reject') throw new Error('offline');
    if (args[0] === 'result-fail') return { ok: false, error: { message: 'no route' } };
    return { ok: true, value: {} };
  }, (...parts) => warnings.push(parts.join(' ')));
  loadClientModule((...parts) => warnings.push(parts.join(' '))).factory().apply(ctx);
  const action = contributions.get('专业').ui;
  action.run(undefined);
  action.run({});
  action.run({ sessionId: '' });
  assert.equal(calls.length, 0);
  assert.equal(warnings.length, 3);
  assert.ok(warnings.every(line => line.includes('[wish-mode]')));
  action.run({ sessionId: 'reject' });
  action.run({ sessionId: 'result-fail' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 2);
  assert.equal(warnings.length, 5);
  assert.ok(warnings.some(line => line.includes('offline')));
  assert.ok(warnings.some(line => line.includes('no route')));
});
