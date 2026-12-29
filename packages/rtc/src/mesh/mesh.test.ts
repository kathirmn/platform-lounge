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
