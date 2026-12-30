import type { ServerWebSocket } from 'bun';
import { BackendError, type Backend } from './types.ts';
import { validateCommand, type Command } from './mod.validateCommand.ts';

export interface SocketData { controller: AbortController; path?: string; readOnly?: boolean; until?: number; over?: ReturnType<typeof setTimeout>; session?: { close(): void; message(value: string | Buffer): void } }

export function createSocketSession(ws: ServerWebSocket<SocketData>, backend: Backend) {
  const signal = ws.data.controller.signal;
  let stopped = false, pending = 0, lastSessions = '', selected = '', lastContent = '', haveContent = false;
  let feedCursor = 0, feedInitialized = false, waited = false, lastIdentity = '';
  let available = new Set<string>();
  // Other computers: a page may choose one, but herdr here cannot read it, so it gets a line of words instead.
  let elsewhere = new Map<string, string>();
  let refused = { target: '', at: 0, letters: false }, typed = { target: '', at: 0 };
  let previews = new Map<string, string>();
  const previewSent = new Set<string>();
  let chain: Promise<void> = Promise.resolve();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const close = () => { stopped = true; clearTimeout(timer); ws.data.controller.abort(); };
  const write = (value: unknown) => {
    if (stopped) return false;
    if (ws.send(JSON.stringify(value)) <= 0) { ws.close(1013, 'slow client'); close(); return false; }
    return true;
  };
  const error = (reason: string) => write({ type: 'error', error: reason });
  const roster = async (force: boolean) => {
    let sessions;
    try { sessions = await backend.dashboardSessions(signal); }
    catch { error('herdr_unavailable'); return false; }
    if (stopped) return false;
    available = new Set(sessions.flatMap(session => session.windows.map(window => `${session.name}:${window.index}`)));
    elsewhere = new Map(sessions.flatMap(session => session.readOnly ? session.windows.map(window => [`${session.name}:${window.index}`, `${window.name} is on ${session.host}: only to look at here.\n${window.topic ?? ''}`] as [string, string]) : []));
    const identity = JSON.stringify(sessions.flatMap(session => session.windows.map(window => [session.name, window.index, window.name, window.agent || ''])));
    const identityChanged = identity !== lastIdentity;
    lastIdentity = identity;
    const data = JSON.stringify(sessions);
    if (force || data !== lastSessions) {
      lastSessions = data;
      if (!write({ type: 'sessions', sessions })) return false;
      if (!write({ type: 'recent', agents: sessions.flatMap(session => session.windows.filter(window => window.agent?.trim()).map(window => ({ target: `${session.name}:${window.index}`, name: window.name, session: session.name }))) })) return false;
    }
    // The live UI resolves feed names through its rendered roster. Replaying on
    // the next normal poll gives every changed identity roster a render turn.
    if (force) {
      try { if (!write({ type: 'teams', teams: backend.teamInventory().teams })) return false; }
      catch { if (!error('teams_unavailable')) return false; }
    }
    // Once, not for ever: a name may carry a topic, and somebody whose topic keeps changing must not silence the rest.
    const wait = force || (identityChanged && !waited);
    waited = wait && !force;
    if (wait) return true;
    if (!feedInitialized) {
      const history = backend.observedFeed.read();
      feedCursor = history.cursor;
      feedInitialized = true;
      if (!write({ type: 'feed-history', events: history.events })) return false;
      // God counts a question only when it comes as news, not out of the history.
      for (const event of backend.observedFeed.waiting()) if (!write({ type: 'feed', event })) return false;
      return true;
    }
    const feed = backend.observedFeed.read(feedCursor);
    feedCursor = feed.cursor;
    for (const event of feed.events) if (!write({ type: 'feed', event })) return false;
    return true;
  };
  const capture = async () => {
    let departed = false;
    if (selected && !available.has(selected)) { selected = ''; haveContent = false; departed = true; }
    for (const target of previews.keys()) if (!available.has(target)) { previews.delete(target); previewSent.delete(target); departed = true; }
    if (departed) error('subscription_target_gone');
    const targets: Record<string, number> = Object.create(null);
    for (const target of previews.keys()) if (!elsewhere.has(target)) targets[target] = 30;
    if (selected && !elsewhere.has(selected)) targets[selected] = 80;
    if (!selected && !previews.size) return;
    let contents: Record<string, string>;
    try { contents = Object.keys(targets).length ? await backend.captureBatch(targets, signal) : Object.create(null); }
    catch { error('capture_unavailable'); return; }
    for (const target of [...previews.keys(), selected]) if (elsewhere.has(target)) contents[target] = elsewhere.get(target)!;
    if (selected && (!haveContent || contents[selected] !== lastContent)) {
      write({ type: 'capture', target: selected, content: contents[selected] });
      lastContent = contents[selected]; haveContent = true;
    }
    const changed: Record<string, string> = Object.create(null);
    for (const [target, previous] of previews) if (!previewSent.has(target) || contents[target] !== previous) {
      changed[target] = contents[target]; previews.set(target, contents[target]); previewSent.add(target);
    }
    if (Object.keys(changed).length) write({ type: 'previews', data: changed });
  };
  const command = async (body: Command, arrived: number) => {
    switch (body.type) {
      case 'select': case 'subscribe':
        if (!body.target || Buffer.byteLength(body.target) > 1024 || (body.scope && !['main', 'preview'].includes(body.scope))) { error('subscription_invalid'); return; }
        if (body.scope === 'preview') {
          if (!previews.has(body.target) && previews.size >= 16) { error('too_many_previews'); return; }
          previews.set(body.target, ''); previewSent.delete(body.target);
        } else { selected = body.target; haveContent = false; }
        await capture(); return;
      case 'subscribe-previews':
        if ((body.targets?.length || 0) > 16) { error('too_many_previews'); return; }
        if (body.targets?.some(target => !target || Buffer.byteLength(target) > 1024)) { error('subscription_invalid'); return; }
        previews = new Map((body.targets || []).map(target => [target, ''])); previewSent.clear(); await capture(); return;
      case 'wake':
        if (ws.data.readOnly) { error('operator_token_required_for_writes'); return; }
        if (!body.target || Buffer.byteLength(body.target) > 1024) { error('target_required'); return; }
        if (body.command?.length) { error('wake_command_not_supported'); return; }
        try { await backend.wake(body.target, signal); }
        catch { error('wake_failed'); return; }
        write({ type: 'action-ok', action: 'wake', target: body.target }); return;
      case 'send': {
        if (ws.data.readOnly) { error('operator_token_required_for_writes'); return; }
        const target = body.target ?? selected;
        const text = Object.hasOwn(body, 'text') ? body.text : body.content;
        if (!target || text === undefined || text === null) { error('target_and_text_required'); return; }
        if (body.inbox || body.attachments?.length) { error('send_options_not_supported'); return; }
        // A page sends its reply as words and, a moment later, Enter. When the words were refused, that Enter would
        // choose whatever answer is marked.
        const enter = /^[\r\n]*$/.test(text), printable = !enter && text >= ' ';
        // God's card sends a slash command letter by letter: after a refused letter the rest of it is refused too, digits
        // and spaces included. A digit after refused words is somebody's answer and passes.
        if (refused.target === target && arrived - refused.at < 2000 && (enter || (printable && refused.letters))) {
          if (printable) refused.at = Date.now();
          error('target_blocked'); return;
        }
        // The question may also come between the accepted words and their Enter, so that Enter counts as words.
        const follows = enter && typed.target === target && arrived - typed.at < 1000;
        if (printable) typed = { target, at: arrived };
        try { await backend.sendLiteral(target, text, body.force === true, signal, follows); }
        catch (reason) {
          // Whatever went wrong, the words are not there, so their Enter must not go either.
          refused = { target, at: Date.now(), letters: printable && /^[^0-9 ]$/u.test(text) };
          if (!(reason instanceof BackendError) || reason.code !== 'target_blocked') { error('send_failed'); return; }
          error('target_blocked'); return;
        }
        write({ type: 'sent', ok: true, target, text, state: 'accepted' }); return;
      }
      default: error('command_not_supported');
    }
  };
  const enqueue = (work: () => Promise<void>) => {
    if (stopped) return;
    if (pending >= 8) { ws.close(1008, 'too many commands'); close(); return; }
    pending++;
    chain = chain.then(async () => { if (!stopped) await work(); }).catch(() => {
      ws.close(1011, 'server operation failed'); close();
    }).finally(() => { pending--; });
  };
  const poll = () => {
    if (stopped) return;
    enqueue(async () => { if (await roster(false)) await capture(); });
    // Schedule only after previous work settles: a slow backend never grows a timer queue.
    void chain.then(() => { if (!stopped) timer = setTimeout(poll, 1000); });
  };
  enqueue(async () => {
    if (!await roster(true)) { ws.close(1011, 'herdr unavailable'); close(); }
  });
  void chain.then(() => { if (!stopped) timer = setTimeout(poll, 1000); });
  return { close, message(value: string | Buffer) {
    if (typeof value !== 'string') { ws.close(1003, 'text JSON required'); close(); return; }
    let body: Command;
    try { body = validateCommand(JSON.parse(value), true); }
    catch { ws.close(1008, 'invalid command JSON'); close(); return; }
    const arrived = Date.now();
    enqueue(() => command(body, arrived));
  } };
}
