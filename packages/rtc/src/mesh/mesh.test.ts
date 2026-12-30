import { expect, it, vi } from 'vitest';
import { DeliveryLedger, studentNeighbors } from './index.js';

it('builds six unique student links and keeps a single accessory outside the mesh', () => {
  const students = ['a', 'b', 'c', 'd'];
  const links = new Set<string>();
  for (const self of students) {
    const neighbors = studentNeighbors(self, students);
    expect(neighbors.size).toBe(3);
    for (const id of neighbors) links.add([self, id].sort().join('-'));
  }
  expect(links.size).toBe(6);
  expect(() => studentNeighbors('a', [...students, 'e'])).toThrow('room_full');
  expect(() => studentNeighbors('a', [...students, 'phone'])).toThrow('room_full');
});

it('suppresses duplicate and concurrent delivery, reopening only a failed edge', async () => {
  const ledger = new DeliveryLedger();
  const send = vi.fn(async (id: string) => id !== 'b');
  const fan = () => Promise.all(['a','b','c'].map((id) =>
    ledger.deliver('page', id, () => send(id))
  ));
  await Promise.all([fan(), fan()]);
  send.mockResolvedValue(true);
  await fan();
  await fan();
  expect(send.mock.calls.flat()).toEqual(['a','b','c','b']);
});

it('resends only the pages a returning classmate is missing', async () => {
  const ledger = new DeliveryLedger();
  const sent: string[] = [];
  const send = (key: string) => ledger.deliver(key, 'peer_b', async () => {
    sent.push(key);
    return true;
  });
  await send('page_1_r1');
  await send('page_2_r1');
  ledger.reconcile('page_1_r1', 'peer_b', true);
  ledger.reconcile('page_2_r1', 'peer_b', false);
  ledger.reconcile('page_3_r1', 'peer_b', true);
  for (const key of ['page_1_r1', 'page_2_r1', 'page_3_r1']) await send(key);
  expect(sent).toEqual(['page_1_r1', 'page_2_r1', 'page_2_r1']);

  let finish: (ok: boolean) => void = () => undefined;
  const slow = ledger.deliver('page_4_r1', 'peer_b', () => new Promise((resolve) => (finish = resolve)));
  ledger.reconcile('page_4_r1', 'peer_b', false);
  await send('page_4_r1');
  expect(sent).not.toContain('page_4_r1');
  finish(true);
  await slow;
});
