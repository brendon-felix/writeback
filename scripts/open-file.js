// With Vite running: swift scripts/webkit-smoke.swift scripts/open-file.js
async (page) => page.evaluate(async () => {
  const { mockIPC, mockWindows } = await import('/node_modules/@tauri-apps/api/mocks.js');
  const { mount, unmount } = await import('/scripts/editor-smoke.ts');
  const { default: FilePicker } = await import('/src/FilePicker.svelte');
  await import('/src/styles.css');
  const entry = (name, folder = false, supported = true) => ({ name, folder, supported });
  const folders = {
    '': [entry('.obsidian', true), entry('Design', true), entry('Topics', true), entry('.env', false, false), entry('data.json'), entry('Home.md'), entry('photo.png', false, false), entry('run.nu')],
    'Design/': [entry('Desk.md')],
    '~/': [entry('Documents', true), entry('todo.txt')],
  };
  const opened = [];
  mockWindows('main');
  mockIPC(async (command, args) => {
    if (command === 'list_local_folder') {
      await new Promise(resolve => setTimeout(resolve, 20));
      if (!folders[args.path]) throw 'This folder does not exist.';
      return { base: '~/Vault', entries: folders[args.path] };
    }
    if (command === 'open_local_file') { opened.push(args.path); return { summary: { id: args.path } }; }
  });
  const assert = (condition, message) => { if (!condition) throw new Error(message); };
  const wait = async (test, message) => {
    for (let i = 0; i < 80; i++) { if (test()) return; await new Promise(requestAnimationFrame); }
    throw new Error(message);
  };
  const app = mount(FilePicker, { target: document.getElementById('app'), props: { relativeTo: null, onClose() {}, onOpen() {} } });
  const input = document.querySelector('.file-picker input');
  const names = () => [...document.querySelectorAll('.file-picker [role=option]')].map(row => row.textContent).join();
  const type = text => { input.value = text; input.dispatchEvent(new Event('input', { bubbles: true })); };
  const press = key => input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  try {
    await wait(() => names() === folders[''].map(e => e.name).join(), 'The vault root was not listed');
    assert(document.querySelectorAll('.file-picker [role=option] svg').length === 8, 'Items lack icons');
    assert(input.placeholder === 'Path in ~/Vault', 'The base folder was not shown');
    type('de');
    await wait(() => names().startsWith('Design'), 'Typing did not filter');
    press('Tab');
    await wait(() => input.value === 'Design/' && names() === 'Desk.md', 'Tab did not enter the folder');
    press('Enter');
    await wait(() => opened[0] === 'Design/Desk.md', 'Enter did not open the relative path');
    type('~');
    await wait(() => names() === 'Documents,todo.txt', '~ did not list home');
    type('~/todo.txt'); press('Enter');
    await wait(() => opened[1] === '~/todo.txt', 'The home path did not open');
    type('Design/Desk.md'); press('Enter');
    await wait(() => opened[2] === 'Design/Desk.md', 'A path submitted before listing did not open');
    type('missing/');
    await wait(() => document.querySelector('.file-error')?.textContent.includes('does not exist'), 'A missing folder showed no error');
    type('');
    await wait(() => names().startsWith('.obsidian') && !document.querySelector('.file-error'), 'The list did not recover');
    press('ArrowUp');
    await wait(() => document.querySelector('.file-picker .current')?.textContent === 'run.nu', 'Selection did not wrap');
    return { lists: true, filters: true, completes: true, home: true, pasted: true, errors: true };
  } finally { if (!window.keepPicker) await unmount(app); }
})
