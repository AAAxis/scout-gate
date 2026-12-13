import {describe, expect, it} from 'vitest';
import {createChatList} from './chatList';
import {dropPlace, inOrder, moveTo} from './chatOrder';
import type {ChatListState} from './chatList';

const later = <T>() => {
  let done!: (value: T) => void;
  let fail!: (error: Error) => void;
  const promise = new Promise<T>((ok, no) => {
    done = ok;
    fail = no;
  });
  return {promise, done, fail};
};
const chat = (id: string) => ({id, title: id, mine: true});
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function setup(ids = ['a', 'b', 'c'], savedOrder: string[] = []) {
  const server = {chats: ids.map(chat), order: savedOrder, saves: [] as string[][]};
  let state: ChatListState = {chats: [], error: null};
  const source = {
    read: async () => server.chats,
    readOrder: async () => server.order,
    saveOrder: async (next: string[]) => {
      server.saves.push(next);
      server.order = next;
    },
    remove: async (id: string) => {
      server.chats = server.chats.filter((x) => x.id !== id);
    },
  };
  const list = createChatList(source, (next) => {
    state = next;
  });
  return {server, source, list, shown: () => state.chats.map((x) => x.id).join(''), error: () => state.error};
}

describe('the order of chats', () => {
  it('puts chats never arranged on top', () => {
    expect(inOrder(['new', 'a', 'b'].map(chat), ['b', 'gone', 'a']).map((x) => x.id)).toEqual(['new', 'b', 'a']);
  });
  it('moves one, never outside the list', () => {
    expect(moveTo(['a', 'b', 'c'], 'a', 99)).toEqual(['b', 'c', 'a']);
    expect(moveTo(['a', 'b', 'c'], 'b', 1)).toBeNull();
    expect(dropPlace(1, 17, 32, 4)).toBe(2);
    expect(dropPlace(1, -900, 32, 4)).toBe(0);
  });
});

describe('moving and deleting chats', () => {
  it('keeps a move, and shows it in the saved order next time', async () => {
    const t = setup();
    await t.list.load();
    await t.list.move('c', 0);
    await t.list.load();
    expect(t.shown()).toBe('cab');
    expect(t.server.saves).toEqual([['c', 'a', 'b']]);
  });

  it('a read that started before a move does not undo it', async () => {
    const t = setup();
    await t.list.load();
    const slow = later<string[]>();
    t.source.readOrder = () => slow.promise;
    const reading = t.list.load();
    await t.list.move('c', 0);
    slow.done([]);
    await reading;
    expect(t.shown()).toBe('cab');
  });

  it('a read during a save does not undo it, and quick moves are saved in turn', async () => {
    const t = setup();
    await t.list.load();
    const gate = later<void>();
    const save = t.source.saveOrder;
    t.source.saveOrder = async (ids) => {
      await gate.promise;
      await save(ids);
    };
    const moving = t.list.move('c', 0);
    void t.list.move('b', 0);
    await t.list.load();
    expect(t.shown()).toBe('bca');
    gate.done();
    await moving;
    expect(t.server.saves.at(-1)).toEqual(['b', 'c', 'a']);
    expect(t.shown()).toBe('bca');
  });

  it('goes back and says so when the order cannot be saved', async () => {
    const t = setup();
    // The table isn't there: reading and saving both fail, the list still shows.
    t.source.readOrder = t.source.saveOrder = async () => {
      throw new Error('no table');
    };
    await t.list.load();
    expect(t.shown()).toBe('abc');
    await t.list.move('c', 0);
    expect(t.shown()).toBe('abc');
    expect(t.error()).toMatch(/wasn’t saved/);
  });

  it('a read that started before a delete does not bring the chat back', async () => {
    const t = setup();
    await t.list.load();
    const slow = later<ReturnType<typeof chat>[]>();
    t.source.read = () => slow.promise;
    const reading = t.list.load();
    expect(await t.list.remove('b')).toBe(true);
    slow.done(['a', 'b', 'c'].map(chat));
    await reading;
    await tick();
    expect(t.shown()).toBe('ac');
  });

  it('keeps the chat and shows why when it was not deleted', async () => {
    const t = setup();
    await t.list.load();
    t.source.remove = async () => {
      throw new Error('Sign in again.');
    };
    expect(await t.list.remove('b')).toBe(false);
    expect(t.shown()).toBe('abc');
    expect(t.error()).toBe('Sign in again.');
  });
});
