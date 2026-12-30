import { expect, it } from 'vitest';
import { SquadStore, parseSocial } from './hangout.js';
import { parseClientSignalingMessage } from './signaling.js';

it('allows only versioned room controls on signaling', () => {
  const parse = (type: string, mode: string) =>
    parseClientSignalingMessage(JSON.stringify({ v: 1, roomCode: 'ROOM01', type, mode })).ok;
  expect(parse('room-mode-set', 'hangout')).toBe(true);
  expect(parse('room-mode-set', 'other')).toBe(false);
  for (const type of ['hangout-chat','hangout-reaction']) expect(parse(type, 'study')).toBe(false);
});

it('bounds, isolates and clears plain text and throttles emoji independently', () => {
  const store = new SquadStore();
  const frame = (text: string, id = 1) => JSON.stringify({ v: 1, text, messageId: String(id), sentAt: 0 });
  const chat = 'hangout-chat';
  const reaction = 'hangout-reaction';
  expect(parseSocial(chat, frame('a'.repeat(500)))).toBeTruthy();
  expect(parseSocial(chat, frame('a'.repeat(501)))).toBeNull();
  expect(parseSocial(reaction, frame('x'))).toBeNull();
  const probe = '<img src=x onerror=alert(1)>';
  expect(store.accept('a', chat, frame(probe), 0)?.text).toBe(probe);
  expect(store.accept('a', chat, frame(probe), 0)).toBeNull();
  for (let i = 2; i <= 6; i++) store.accept('a', chat, frame('x', i), 0);
  expect(store.accept('a', chat, frame('x', 7), 0)).toBeNull();
  for (let i = 7; i <= 9; i++) expect(store.accept('a', reaction, frame('🔥', i), 0)).toBeTruthy();
  expect(store.accept('a', reaction, frame('🔥', 10), 0)).toBeNull();
  for (let i = 1; i <= 101; i++) store.accept('b', chat, frame('x', i), i * 4000);
  expect(store.messages).toHaveLength(100);
  store.clear();
  expect(store.messages).toEqual([]);
  expect(store.accept('a', chat, frame(probe), 0)).toBeTruthy();
});
