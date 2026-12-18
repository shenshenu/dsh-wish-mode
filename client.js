/**
 * dsh-wish-mode v0.2.0 — browser half.
 *
 * DSH 0.3.0-rc.2 only accepts lowercase ASCII host command names. The browser
 * command surface accepts client-owned contributions by exact typed name, so
 * this module exposes the two short Chinese switches /专业 and /大白话 and
 * forwards them to the host's /wish-style command. Nothing is rendered and
 * no draft or ordinary chat message is sent.
 */
window.__ModuleLoader__.load({
  id: 'dsh-wish-mode',
  factory() {
    return {
      inject: ['commandUi', 'remote', 'remote.commands'],
      apply(ctx) {
        async function forward(session, style) {
          try {
            const sessionId = session && session.sessionId;
            if (typeof sessionId !== 'string' || sessionId.length === 0) {
              console.warn('[wish-mode] /' + (style === 'pro' ? '专业' : '大白话') + ': 无法确定当前会话，风格没有切换。');
              return;
            }
            const result = await ctx.remote.commands.execute(sessionId, '/wish-style ' + style, []);
            if (!result || result.ok !== true) {
              const why = result && result.error && result.error.message ? result.error.message : '未知错误';
              console.warn('[wish-mode] 切换说话风格失败：' + why);
            }
          } catch (error) {
            console.warn('[wish-mode] 切换说话风格失败：' + (error && error.message ? error.message : String(error)));
          }
        }

        ctx.effect(() => ctx.commandUi.register({
          name: '专业',
          label: () => '切换到专业模式',
          description: () => '许愿回复用词准确、信息完整、条理严谨；关键难词首次出现时简短解释',
          available: () => true,
          ui: { kind: 'action', run: (session) => { void forward(session, 'pro'); } },
        }), 'wish-mode: /专业 shortcut');

        ctx.effect(() => ctx.commandUi.register({
          name: '大白话',
          label: () => '切换到非常大白话模式',
          description: () => '许愿回复先说结论，用短句和日常词；专业词换成大白话，非用不可就当场解释',
          available: () => true,
          ui: { kind: 'action', run: (session) => { void forward(session, 'plain'); } },
        }), 'wish-mode: /大白话 shortcut');
      },
    };
  },
});

