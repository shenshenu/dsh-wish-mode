// Unit tests for dsh-wish-mode. No network, no model, no dependencies:
//   node --test test/wish-mode.test.mjs
// The fakes below model only the DSH host behavior this plugin relies on.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  apply, name, inject, WISH_RULES, SECTION_NAME, SECTION_ORDER, SECTION_RETIREMENT,
  parseWishCommand, buildCompilerPrompt, buildKickoff, createWishUserMessage,
  formatLocalTime, previewWish,
} from '../index.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

class FakePrompt {
  constructor() {
    this.registrations = [];
    this.seq = 0;
  }
  section(definition) {
    if (!definition || typeof definition.text !== 'string' || definition.text.length === 0) {
      throw new TypeError('section text must be a non-empty string');
    }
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
  constructor() {
    this.definitions = new Map();
    this.registerCalls = [];
  }
  register(definition) {
    this.registerCalls.push(definition);
    this.definitions.set(definition.name, definition);
    return () => {
      if (this.definitions.get(definition.name) === definition) this.definitions.delete(definition.name);
    };
  }
  get(commandName) { return this.definitions.get(commandName); }
}

class FakeHost {
  constructor() {
    this.commands = new FakeCommands();
    this.warnings = [];
    this.logger = { warn: (...parts) => { this.warnings.push(parts.join(' ')); } };
    this.cleanup = undefined;
  }
  effect(execute, label) {
    assert.equal(typeof label, 'string');
    const iterator = execute();
    const disposers = [];
    for (const disposer of iterator) {
      assert.equal(typeof disposer, 'function');
      disposers.push(disposer);
    }
    this.cleanup = () => {
      for (const disposer of disposers.splice(0).reverse()) disposer();
    };
    return this.cleanup;
  }
}

function makeAgent() {
  const prompt = new FakePrompt();
  const agent = {
    ctx: { systemPrompt: prompt },
    followups: [],
    followupError: undefined,
    // Mirrors agent.followup(message): enqueue for the next turn and wake the agent.
    followup(message) {
      if (this.followupError) throw this.followupError;
      this.followups.push(message);
    },
  };
  return agent;
}

function setup() {
  const host = new FakeHost();
  apply(host);
  const definition = host.commands.get('wish');
  assert.ok(definition, 'apply() must register the /wish command');
  const invoke = (agent, rawInput, attachments = []) => definition.handler({
    agent, rawInput, attachments, signal: new AbortController().signal,
  });
  return { host, definition, invoke };
}

function open(invoke, agent, wish = '我想做一个个人博客', attachments = []) {
  const result = invoke(agent, wish, attachments);
  assert.equal(result.kind, 'success', JSON.stringify(result));
  return result;
}

test('plugin exports: host commands + systemPrompt injection, no serializability surprises', () => {
  assert.equal(name, 'wish-mode');
  assert.deepEqual(inject, ['commands', 'systemPrompt']);
  assert.equal(typeof apply, 'function');
  assert.equal(SECTION_NAME, 'wish-mode:compiler');
  assert.equal(SECTION_ORDER, 8000);
  assert.ok(typeof WISH_RULES === 'string' && WISH_RULES.length > 2500);
});

test('/wish and /wish-style definitions carry discovery metadata and /wish accepts attachments', () => {
  const { host, definition } = setup();
  assert.equal(host.commands.registerCalls.length, 2);
  assert.equal(definition.name, 'wish');
  assert.match(definition.description, /许愿模式/);
  assert.deepEqual(definition.input, { hint: '<愿望> | status | off | help', attachments: true });
  assert.equal(typeof definition.handler, 'function');
  const style = host.commands.get('wish-style');
  assert.ok(style, 'apply() must register the internal /wish-style command');
  assert.match(style.description, /切换说话风格/);
  assert.deepEqual(style.input, { hint: 'pro | plain' });
  assert.equal(typeof style.handler, 'function');
});

test('normal messages do nothing: no prompt section and no model wake-up until /wish <wish>', () => {
  const { host, invoke } = setup();
  const agent = makeAgent();
  // Loading the plugin alone must not attach rules to anyone.
  assert.equal(agent.ctx.systemPrompt.activeCount, 0);
  assert.equal(agent.followups.length, 0);
  // Help/status/off are plugin-local and never wake the model or register a section.
  for (const input of ['', 'help', 'status', 'off', '状态', '关闭']) {
    invoke(agent, input);
    assert.equal(agent.ctx.systemPrompt.activeCount, 0);
    assert.equal(agent.followups.length, 0);
  }
  // The plugin registers no message hook or event listener; only its two commands.
  assert.equal(host.commands.registerCalls.length, 2);
  assert.equal(host.commands.definitions.size, 2);
});

test('parseWishCommand: reserved words only when the whole input matches, any other text is a wish', () => {
  for (const input of ['', '   ', '\n\t ', undefined, null, 42]) {
    assert.deepEqual(parseWishCommand(input), { kind: 'help' });
  }
  for (const input of ['help', 'HELP', 'Help', ' help ', '?', '？', '帮助']) {
    assert.equal(parseWishCommand(input).kind, 'help', input);
  }
  for (const input of ['status', 'STATUS', ' status ', '状态']) {
    assert.equal(parseWishCommand(input).kind, 'status', input);
  }
  for (const input of ['off', 'OFF', ' off ', 'exit', 'EXIT', 'stop', '关闭', '退出', '停止']) {
    assert.equal(parseWishCommand(input).kind, 'off', input);
  }
  assert.deepEqual(parseWishCommand(' 我想做一个个人博客 '), { kind: 'wish', wish: '我想做一个个人博客' });
  assert.deepEqual(parseWishCommand(' 第一行\n第二行 '), { kind: 'wish', wish: '第一行\n第二行' });
  for (const input of ['off the clock', 'status of my visa', 'help me write a poem', '关闭按钮太丑了', '退出登录后总是白屏']) {
    assert.deepEqual(parseWishCommand(input), { kind: 'wish', wish: input });
  }
});

test('opening a wish: registers one per-agent section, returns success synchronously, wakes the model once', () => {
  const { invoke } = setup();
  const agent = makeAgent();
  const result = invoke(agent, '  我想做一个个人博客  ');
  assert.equal(typeof result.then, 'undefined', 'handler must return synchronously');
  assert.equal(result.kind, 'success');
  for (const text of [
    '许愿模式已开启', '只对当前会话生效', '当前愿望：我想做一个个人博客',
    '1~3 个带取舍的选择题', '「愿望规格卡」前不会开工', '/wish status', '/wish off',
  ]) assert.ok(result.text.includes(text), 'missing in result: ' + text);

  const prompt = agent.ctx.systemPrompt;
  assert.equal(prompt.activeCount, 1);
  const def = prompt.active.definition;
  assert.equal(def.name, SECTION_NAME);
  assert.equal(def.order, 8000);
  assert.equal(def.interpolate, false);
  assert.equal(def.retirement, SECTION_RETIREMENT);
  assert.match(def.retirement, /许愿模式已关闭/);
  assert.match(def.retirement, /普通助手模式/);
  assert.ok(def.text.includes('我想做一个个人博客'));
  assert.ok(def.text.includes(WISH_RULES));
  assert.ok(def.text.includes('# 当前会话的许愿状态'));
  assert.match(def.text, /开启时间：\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/);

  assert.equal(agent.followups.length, 1);
  const message = agent.followups[0];
  assert.equal(message.role, 'user');
  assert.match(message.id, UUID_RE);
  assert.deepEqual(message.source, { kind: 'user' });
  assert.deepEqual(Object.keys(message).sort(), ['content', 'id', 'role', 'source']);
  assert.equal(message.content.length, 1);
  assert.deepEqual(message.content[0], { type: 'text', text: buildKickoff('我想做一个个人博客', { hasAttachments: false }) });
  assert.ok(message.content[0].text.includes('原愿望：我想做一个个人博客'));
  assert.ok(message.content[0].text.includes('现在只做「澄清」，不要开工'));
  assert.ok(message.content[0].text.includes('ask_user_question'));
  assert.ok(message.content[0].text.includes('1~3 个最关键的选择题'));
  assert.ok(message.content[0].text.includes('按推荐来（你看着办）'));
  assert.ok(message.content[0].text.includes('不要写规格卡'));
  assert.ok(!message.content[0].text.includes('前面的附件'));
  // Same shape as dsh-llm's createUserMessage: immutable all the way down.
  assert.ok(Object.isFrozen(message));
  assert.ok(Object.isFrozen(message.content));
  assert.ok(Object.isFrozen(message.content[0]));
  assert.ok(Object.isFrozen(message.source));
  assert.throws(() => { message.content[0].text = 'changed'; }, TypeError);
});

test('WISH_RULES covers all six steps and every hard requirement', () => {
  const required = [
    '许愿模式（Wish Compiler）工作规则', '只对当前会话生效',
    // Step 1
    '第 1 步：识别许愿', '/wish <愿望>', '不要因为普通聊天里出现「我想要」「帮我」之类的字眼', '普通消息', '模式会一直保持到 /wish off',
    // Step 2
    '第 2 步：澄清', '2~4 句符合当前风格的话复述', 'ask_user_question', '1~3 个真正影响结果和取舍的关键选择题', '2~4 个选项',
    '「选它得到什么 + 要付什么代价」', '「（推荐）」', '每一道题都必须带一个「按推荐来（你看着办）」选项',
    '不要搞成二十问式表单', '同一轮接着做', '没有 ask_user_question 工具', '编号清楚的文字选择题',
    // Step 3
    '第 3 步：愿望规格卡', '- 目标：', '- 交付物：', '- 不做什么：', '- 限制：', '- 验收标准：', '3~6 条可检查的条件',
    '- 路线对比：', '2~3 条路线', '快而糙', '慢而精', '省钱', '主要风险：', '2~3 个最容易翻车的点',
    '「按推荐开工（推荐）」「换路线」「只到规格先不做」', '在用户明确选择「按推荐开工」之前，禁止执行', '不假装已经开工',
    // Step 4
    '第 4 步：选路线 + 装备', '工具、skill', '子智能体', '自动挑合适的工具、技能、模型和做法', '不要让用户替你选技术细节',
    '2~5 个里程碑', '产出物是什么、做完用什么方式验证', '竖切', '端到端跑通', '只取回结论和证据',
    // Step 5
    '第 5 步：分段执行、报进度、给证据', '先给计划', '真实运行、测试', '截图', '跑的命令与结果', '1~5 行简短汇报',
    '「继续（推荐）」「调整」「停」', '低风险、机械、在已确认范围内的步骤直接做', '查清根因再改', '不能编造证据',
    '用户中途换愿望', '旧确认作废',
    // Step 6
    '第 6 步：验收 + 复盘', '✅ 通过', '❌ 没通过', '⚠️ 未能验证', '每条都要附证据', '⚠️ 不能算通过',
    '只重做不对的部分', '保留做对的部分', '3~5 句话复盘', '模式继续保留，直到用户输入 /wish off',
    // Tone and safety
    '每一轮回复都服从本规则末尾的「当前说话风格」', '「非常大白话模式」和「专业模式」两种', '切换后所有对外文字立刻换成新风格',
    '先给结论或最重要的信息', '直说取舍', '永远给出你的推荐', '不拍马屁', '不写作文式道歉',
    '「随便」「按推荐来」「你看着办」', '直接推进下一步', '不替用户花钱', '不乱删、不覆盖用户的数据',
    '不替用户对外发消息、发帖、提交或发布', '不编造事实、测试结果、截图或文件',
  ];
  for (const phrase of required) assert.ok(WISH_RULES.includes(phrase), 'WISH_RULES is missing: ' + phrase);
  const cjk = (WISH_RULES.match(/[\u4e00-\u9fff]/g) || []).length;
  assert.ok(cjk >= 1800 && cjk <= 2800, 'expected a focused rulebook, got ' + cjk + ' CJK characters');
  assert.ok(WISH_RULES.length <= 3200, 'rulebook should stay compact; got ' + WISH_RULES.length + ' chars');
});

test('buildCompilerPrompt is literal for hostile-looking wish text and keeps the wish verbatim', () => {
  const wish = '用 {{name}} 和 §{notAPlaceholder} 还有 §code§、反斜杠 \\ 与换行\n第二行做个小工具';
  const prompt = buildCompilerPrompt(wish, new Date(2026, 0, 2, 3, 4, 5).getTime());
  assert.ok(prompt.startsWith(WISH_RULES));
  assert.ok(prompt.includes(wish), 'wish must be embedded verbatim');
  assert.ok(prompt.includes('<<<愿望原文开始\n' + wish + '\n愿望原文结束>>>'));
  assert.ok(prompt.includes('开启时间：2026-01-02 03:04:05'));
  assert.ok(prompt.includes('只做「澄清」'));
  assert.ok(prompt.includes('用户确认「按推荐开工」前绝不开工'));
  // Builders never interpolate or evaluate wish text.
  assert.ok(prompt.includes('{{name}}'));
  assert.ok(prompt.includes('§{notAPlaceholder}'));
  // Text is embedded, not concatenated into rules; braces cannot alter the rules.
  assert.ok(prompt.indexOf('{{name}}') > prompt.indexOf('# 当前会话的许愿状态'));
});

test('buildKickoff: asks only for clarification first, mentions attachments only when present', () => {
  const plain = buildKickoff('开一家只卖三种面包的小店网站');
  assert.ok(plain.startsWith('【许愿模式已开启】'));
  assert.ok(plain.includes('原愿望：开一家只卖三种面包的小店网站'));
  for (const phrase of ['现在只做「澄清」，不要开工', '2~4 句大白话复述', 'ask_user_question', '先不要给完整方案，不要写规格卡', '不要调用执行类工具', '不要开始实现', '按推荐来（你看着办）', '每一题都必须有', '没有 ask_user_question 工具', '编号清楚的文字选择题']) {
    assert.ok(plain.includes(phrase), 'kickoff missing: ' + phrase);
  }
  assert.ok(!plain.includes('前面的附件') && !plain.includes('参考材料'));
  const withFiles = buildKickoff('wish', { hasAttachments: true });
  assert.ok(withFiles.includes('这条消息前面的附件是用户随愿望提交的参考材料'));
});

test('attachments from the /wish invocation lead the kickoff content, in order, without mutating inputs', () => {
  const { invoke } = setup();
  const agent = makeAgent();
  const attachments = [
    { type: 'text', text: 'REFERENCE-FILE-CONTENT' },
    { type: 'image', attachment: { id: 'img-1', mediaType: 'image/png' } },
  ];
  const before = JSON.stringify(attachments);
  const result = open(invoke, agent, '按附件里的需求做个海报', attachments);
  assert.ok(result.text.includes('参考材料：2 项'));
  assert.equal(agent.followups.length, 1);
  const content = agent.followups[0].content;
  assert.equal(content.length, 3);
  assert.deepEqual(content[0], attachments[0]);
  assert.deepEqual(content[1], attachments[1]);
  assert.notEqual(content[0], attachments[0], 'message content should be a cloned, frozen snapshot');
  assert.equal(content[2].type, 'text');
  assert.ok(content[2].text.startsWith('【许愿模式已开启】'));
  assert.ok(content[2].text.includes('前面的附件是用户随愿望提交的参考材料'));
  assert.equal(JSON.stringify(attachments), before, 'caller attachments must not be mutated');
  assert.ok(Object.isFrozen(content[0]) && Object.isFrozen(content[1]));
});

test('status / help / off flow: plugin-local responses never wake the model; off retires the rules', () => {
  const { invoke } = setup();
  const agent = makeAgent();
  const wish = '给小区流浪猫做一个喂食点地图；先只做手机网页版。';

  let status = invoke(agent, 'status');
  assert.equal(status.kind, 'success');
  assert.ok(status.text.includes('未开启'));
  assert.ok(status.text.includes('/wish <你的愿望>'));
  assert.ok(invoke(agent, ' 状态 ').text.includes('未开启'));
  for (const input of ['', '  ', 'help', 'HELP', '?', '帮助']) {
    const help = invoke(agent, input);
    assert.equal(help.kind, 'success');
    for (const phrase of ['用法：', '/wish <愿望>', '/wish status', '/wish off', '/wish help', '六步走', '愿望规格卡', '只作用于当前会话']) {
      assert.ok(help.text.includes(phrase), 'help missing: ' + phrase);
    }
    assert.ok(!help.text.includes('当前状态：已开启'));
  }
  assert.equal(agent.ctx.systemPrompt.activeCount, 0);
  assert.equal(agent.followups.length, 0);

  open(invoke, agent, wish);
  assert.equal(agent.followups.length, 1);
  assert.equal(agent.ctx.systemPrompt.activeCount, 1);

  status = invoke(agent, 'status');
  assert.equal(status.kind, 'success');
  assert.ok(status.text.includes('许愿模式：已开启（只对当前会话生效）'));
  assert.ok(status.text.includes('当前愿望：\n' + wish), 'status shows the full wish text');
  assert.match(status.text, /开启时间：\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/);
  assert.ok(status.text.includes('/wish off'));
  assert.ok(status.text.includes('内存'));
  assert.ok(invoke(agent, '状态').text.includes(wish));
  assert.ok(invoke(agent, 'help').text.includes('当前状态：已开启'));
  assert.equal(agent.followups.length, 1, 'status/help must not send follow-ups');
  assert.equal(agent.ctx.systemPrompt.activeCount, 1);

  const off = invoke(agent, 'off');
  assert.equal(off.kind, 'success');
  assert.ok(off.text.includes('许愿模式已关闭'));
  assert.ok(off.text.includes('当前愿望记录已清除'));
  assert.equal(agent.ctx.systemPrompt.activeCount, 0);
  assert.equal(agent.ctx.systemPrompt.registrations.length, 0);
  assert.equal(agent.followups.length, 1);
  assert.ok(invoke(agent, 'status').text.includes('未开启'));
  assert.ok(invoke(agent, 'help').text.includes('/wish <愿望>'));
  assert.ok(!invoke(agent, 'help').text.includes('当前状态：已开启'));

  const again = invoke(agent, 'off');
  assert.equal(again.kind, 'success');
  assert.ok(again.text.includes('原本就没有开启'));
  assert.equal(agent.ctx.systemPrompt.activeCount, 0);
});

test('every documented off alias closes the mode', () => {
  for (const alias of ['off', 'OFF', ' off ', 'exit', 'EXIT', 'stop', '关闭', '退出', '停止']) {
    const { invoke } = setup();
    const agent = makeAgent();
    open(invoke, agent, '测试别名 ' + alias);
    assert.equal(agent.ctx.systemPrompt.activeCount, 1);
    const result = invoke(agent, alias);
    assert.equal(result.kind, 'success', alias);
    assert.ok(result.text.includes('许愿模式已关闭'), alias);
    assert.equal(agent.ctx.systemPrompt.activeCount, 0, alias);
    assert.ok(invoke(agent, 'status').text.includes('未开启'), alias);
  }
});

test('a new /wish replaces the old one cleanly: one live section, old registration disposed, new kickoff sent', () => {
  const { invoke } = setup();
  const agent = makeAgent();
  const prompt = agent.ctx.systemPrompt;
  open(invoke, agent, '旧愿望：做一个提醒喝水的桌面挂件');
  const firstRegistration = prompt.registrations[0];
  assert.equal(prompt.activeCount, 1);

  const result = invoke(agent, '新愿望：做一个帮我整理读书笔记的网页');
  assert.equal(result.kind, 'success');
  assert.ok(result.text.includes('已换成新愿望，许愿模式继续开启'));
  assert.ok(result.text.includes('当前愿望：新愿望：做一个帮我整理读书笔记的网页'));
  assert.equal(prompt.activeCount, 1, 'only the new registration may remain');
  assert.equal(firstRegistration.disposed, true, 'old disposer was called');
  assert.ok(!prompt.registrations.includes(firstRegistration));
  assert.ok(prompt.active.definition.text.includes('新愿望：做一个帮我整理读书笔记的网页'));
  assert.ok(!prompt.active.definition.text.includes('旧愿望：做一个提醒喝水的桌面挂件'));
  assert.equal(agent.followups.length, 2);
  assert.ok(agent.followups[1].content[0].text.includes('原愿望：新愿望：做一个帮我整理读书笔记的网页'));
  assert.ok(!agent.followups[1].content[0].text.includes('旧愿望'));
  assert.notEqual(agent.followups[0].id, agent.followups[1].id);

  const status = invoke(agent, 'status');
  assert.ok(status.text.includes('新愿望：做一个帮我整理读书笔记的网页'));
  assert.ok(!status.text.includes('旧愿望：做一个提醒喝水的桌面挂件'));

  // A third wish still replaces cleanly (no accumulation over repeated use).
  open(invoke, agent, '第三个愿望');
  assert.equal(prompt.activeCount, 1);
  assert.ok(prompt.active.definition.text.includes('第三个愿望'));
  assert.equal(agent.followups.length, 3);
  invoke(agent, 'off');
  assert.equal(prompt.activeCount, 0);
});

test('state and rules are isolated per agent; closing one session leaves the others untouched', () => {
  const { invoke } = setup();
  const agentA = makeAgent();
  const agentB = makeAgent();
  const agentC = makeAgent();
  open(invoke, agentA, 'A 的愿望：做一顿晚饭');
  open(invoke, agentB, 'B 的愿望：整理一周的日程');
  assert.equal(agentA.ctx.systemPrompt.activeCount, 1);
  assert.equal(agentB.ctx.systemPrompt.activeCount, 1);
  assert.ok(agentA.ctx.systemPrompt.active.definition.text.includes('A 的愿望：做一顿晚饭'));
  assert.ok(!agentA.ctx.systemPrompt.active.definition.text.includes('B 的愿望'));
  assert.ok(agentB.ctx.systemPrompt.active.definition.text.includes('B 的愿望：整理一周的日程'));
  assert.ok(!agentB.ctx.systemPrompt.active.definition.text.includes('A 的愿望'));
  assert.equal(agentA.followups.length, 1);
  assert.equal(agentB.followups.length, 1);
  assert.equal(agentC.ctx.systemPrompt.activeCount, 0);
  assert.ok(invoke(agentC, 'status').text.includes('未开启'));

  invoke(agentB, 'off');
  assert.equal(agentB.ctx.systemPrompt.activeCount, 0);
  assert.equal(agentA.ctx.systemPrompt.activeCount, 1);
  assert.ok(invoke(agentA, 'status').text.includes('A 的愿望：做一顿晚饭'));
  assert.ok(!invoke(agentA, 'status').text.includes('B 的愿望'));
  assert.equal(agentA.followups.length, 1);
  open(invoke, agentC, 'C 的愿望');
  assert.ok(agentC.ctx.systemPrompt.active.definition.text.includes('C 的愿望'));
  assert.ok(agentA.ctx.systemPrompt.active.definition.text.includes('A 的愿望：做一顿晚饭'));
});

test('if follow-up delivery fails, the attempted wish is rolled back and earlier rules keep working', () => {
  const { invoke } = setup();
  const agent = makeAgent();
  const prompt = agent.ctx.systemPrompt;

  // First-ever attempt fails: nothing left behind.
  agent.followupError = new Error('inbox unavailable');
  const failedFirst = invoke(agent, '第一个愿望会失败');
  assert.equal(failedFirst.kind, 'error');
  assert.ok(failedFirst.text.includes('许愿模式没能启动'));
  assert.ok(failedFirst.text.includes('inbox unavailable'));
  assert.equal(prompt.activeCount, 0);
  assert.equal(agent.followups.length, 0);
  assert.ok(invoke(agent, 'status').text.includes('未开启'));

  // A normal open works afterwards.
  agent.followupError = undefined;
  open(invoke, agent, '稳定的旧愿望');
  const originalRegistration = prompt.registrations[0];
  assert.equal(agent.followups.length, 1);

  // Replacing fails: the new registration is rolled back, old one stays live.
  agent.followupError = new Error('queue full');
  const failedReplace = invoke(agent, '换愿望时会失败');
  assert.equal(failedReplace.kind, 'error');
  assert.ok(failedReplace.text.includes('原来的愿望和规则仍然可用'));
  assert.ok(failedReplace.text.includes('queue full'));
  assert.equal(prompt.activeCount, 1);
  assert.equal(prompt.registrations[0], originalRegistration);
  assert.equal(originalRegistration.disposed, false);
  assert.ok(prompt.active.definition.text.includes('稳定的旧愿望'));
  assert.ok(!prompt.active.definition.text.includes('换愿望时会失败'));
  assert.equal(agent.followups.length, 1);
  const status = invoke(agent, 'status');
  assert.ok(status.text.includes('稳定的旧愿望'));
  assert.ok(!status.text.includes('换愿望时会失败'));

  // Retry succeeds and actually replaces.
  agent.followupError = undefined;
  open(invoke, agent, '重试后的新愿望');
  assert.equal(prompt.activeCount, 1);
  assert.equal(originalRegistration.disposed, true);
  assert.ok(prompt.active.definition.text.includes('重试后的新愿望'));
  assert.equal(agent.followups.length, 2);
});

test('if registering the section throws, the command reports a Chinese error and preserves previous state', () => {
  const { invoke } = setup();

  // First open fails in section().
  const agent1 = makeAgent();
  const prompt1 = agent1.ctx.systemPrompt;
  const original1 = prompt1.section.bind(prompt1);
  prompt1.section = () => { throw new Error('prompt registry offline'); };
  const first = invoke(agent1, '第一次就注册失败');
  assert.equal(first.kind, 'error');
  assert.ok(first.text.includes('注册本会话的规则失败'));
  assert.ok(first.text.includes('prompt registry offline'));
  assert.ok(first.text.includes('当前没有开启许愿模式'));
  assert.equal(prompt1.activeCount, 0);
  assert.equal(agent1.followups.length, 0);
  assert.ok(invoke(agent1, 'status').text.includes('未开启'));
  prompt1.section = original1;
  open(invoke, agent1, '恢复后可以开启');
  assert.equal(prompt1.activeCount, 1);

  // Replace fails in section(): old rules remain live and old state is reported.
  const agent2 = makeAgent();
  const prompt2 = agent2.ctx.systemPrompt;
  open(invoke, agent2, '原来的稳定愿望');
  const original2 = prompt2.section.bind(prompt2);
  prompt2.section = () => { throw new Error('boom'); };
  const replaced = invoke(agent2, '新愿望注册会失败');
  assert.equal(replaced.kind, 'error');
  assert.ok(replaced.text.includes('注册本会话的规则失败'));
  assert.ok(replaced.text.includes('原来的愿望和规则没有改动'));
  assert.equal(prompt2.activeCount, 1);
  assert.ok(prompt2.active.definition.text.includes('原来的稳定愿望'));
  assert.equal(agent2.followups.length, 1);
  assert.ok(!invoke(agent2, 'status').text.includes('新愿望注册会失败'));
  prompt2.section = original2;
  open(invoke, agent2, '新愿望注册会成功');
  assert.ok(prompt2.active.definition.text.includes('新愿望注册会成功'));
});

test('a section() that returns no disposer is treated as an error, not left dangling', () => {
  const { invoke } = setup();
  const agent = makeAgent();
  const prompt = agent.ctx.systemPrompt;
  const original = prompt.section.bind(prompt);
  prompt.section = () => null;
  const result = invoke(agent, '没有返回关闭句柄的愿望');
  assert.equal(result.kind, 'error');
  assert.ok(result.text.includes('没有返回可用于关闭的句柄'));
  assert.equal(agent.followups.length, 0);
  assert.equal(prompt.activeCount, 0);
  prompt.section = original;
  open(invoke, agent, '正常的愿望');
  assert.equal(agent.ctx.systemPrompt.activeCount, 1);
});

test('missing host capabilities produce a friendly error instead of throwing', () => {
  const { definition, invoke } = setup();
  const noFollowup = makeAgent();
  noFollowup.followup = undefined;
  const a = invoke(noFollowup, '愿望 A');
  assert.equal(a.kind, 'error');
  assert.ok(a.text.includes('没能启动'));
  assert.ok(a.text.includes('systemPrompt'));

  const noPrompt = makeAgent();
  noPrompt.ctx.systemPrompt = undefined;
  const b = invoke(noPrompt, '愿望 B');
  assert.equal(b.kind, 'error');
  assert.ok(b.text.includes('没能启动'));

  const noCtx = { followup() {} };
  const c = invoke(noCtx, '愿望 C');
  assert.equal(c.kind, 'error');
  assert.ok(c.text.includes('没能启动'));

  // A thrown getter anywhere inside the handler is caught and reported as kind=error.
  const badAgent = makeAgent();
  const thrown = definition.handler({
    agent: badAgent,
    get rawInput() { throw new Error('raw input exploded'); },
    attachments: [],
    signal: new AbortController().signal,
  });
  assert.equal(thrown.kind, 'error');
  assert.ok(thrown.text.includes('这次没处理成功'));
  assert.ok(thrown.text.includes('raw input exploded'));
  assert.ok(typeof thrown.text === 'string' && thrown.text.length > 0);
  assert.equal(badAgent.ctx.systemPrompt.activeCount, 0);
  assert.equal(badAgent.followups.length, 0);

  // A missing invocation is also contained.
  const nul = definition.handler(undefined);
  assert.equal(nul.kind, 'success');
  assert.ok(nul.text.includes('用法：'));
});

test('uncloneable attachments roll back the new section and preserve the previous wish', () => {
  const { invoke } = setup();
  const agent = makeAgent();
  const prompt = agent.ctx.systemPrompt;
  open(invoke, agent, '旧愿望还在');
  const before = prompt.registrations[0];
  const result = invoke(agent, '带坏附件的新愿望', [{ type: 'text', text: () => 'not clonable' }]);
  assert.equal(result.kind, 'error');
  assert.ok(result.text.includes('规则没能送达模型'));
  assert.equal(prompt.activeCount, 1);
  assert.equal(prompt.registrations[0], before);
  assert.equal(before.disposed, false);
  assert.equal(agent.followups.length, 1);
  assert.ok(invoke(agent, 'status').text.includes('旧愿望还在'));
});

test('plugin unload removes every agent section and the command; repeated cleanup is harmless', () => {
  const { host, invoke, definition } = setup();
  const agentA = makeAgent();
  const agentB = makeAgent();
  open(invoke, agentA, 'A 愿望');
  open(invoke, agentB, 'B 愿望');
  assert.equal(agentA.ctx.systemPrompt.activeCount, 1);
  assert.equal(agentB.ctx.systemPrompt.activeCount, 1);
  assert.equal(typeof host.cleanup, 'function');

  host.cleanup();
  assert.equal(agentA.ctx.systemPrompt.activeCount, 0);
  assert.equal(agentB.ctx.systemPrompt.activeCount, 0);
  assert.equal(host.commands.definitions.size, 0);
  assert.deepEqual(host.warnings, []);
  // Memory state was cleared too: the lingering handler closure now reports "not active".
  assert.ok(invoke(agentA, 'status').text.includes('未开启'));
  assert.equal(definition.handler({ agent: agentA, rawInput: 'help', attachments: [], signal: new AbortController().signal }).kind, 'success');
  // No follow-ups were sent by teardown.
  assert.equal(agentA.followups.length, 1);
  assert.equal(agentB.followups.length, 1);
  assert.doesNotThrow(() => host.cleanup());
});

test('formatLocalTime and previewWish are stable, Unicode-aware helpers', () => {
  assert.equal(formatLocalTime(new Date(2026, 0, 2, 3, 4, 5).getTime()), '2026-01-02 03:04:05');
  assert.equal(formatLocalTime(new Date(2026, 10, 22, 23, 59, 0).getTime()), '2026-11-22 23:59:00');
  assert.equal(previewWish('  第一行\n\n  第二行\t结束  '), '第一行 第二行 结束');
  assert.equal(previewWish('很短'), '很短');
  const long = '愿'.repeat(200);
  const cut = previewWish(long, 96);
  assert.equal(Array.from(cut).length, 97, '96 characters plus ellipsis');
  assert.ok(cut.endsWith('…'));
  const emoji = '✨'.repeat(100);
  const emojiCut = previewWish(emoji, 10);
  assert.equal(emojiCut, '✨'.repeat(10) + '…', 'must not split surrogate pairs');
});

test('createWishUserMessage matches the dsh-llm helper contract: fresh id, role=user, cloned and deep-frozen', () => {
  const input = { content: [{ type: 'text', text: 'hello' }], source: { kind: 'user' } };
  const one = createWishUserMessage(input);
  const two = createWishUserMessage(input);
  assert.equal(one.role, 'user');
  assert.match(one.id, UUID_RE);
  assert.match(two.id, UUID_RE);
  assert.notEqual(one.id, two.id);
  assert.deepEqual(Object.keys(one).sort(), ['content', 'id', 'role', 'source']);
  assert.deepEqual(one.content, input.content);
  assert.deepEqual(one.source, { kind: 'user' });
  assert.notEqual(one.content, input.content);
  assert.ok(Object.isFrozen(one) && Object.isFrozen(one.content) && Object.isFrozen(one.content[0]) && Object.isFrozen(one.source));
  assert.deepEqual(JSON.parse(JSON.stringify(one)), one);
  assert.throws(() => { one.source.kind = 'system'; }, TypeError);
});
