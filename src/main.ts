import { mount } from 'svelte';
import { getCurrentWindow } from '@tauri-apps/api/window';
import Workspace from './Workspace.svelte';
import Capture from './Capture.svelte';
import './styles.css';

const target = document.getElementById('app')!;
const mac = /Mac/.test(navigator.platform);
if (mac) document.documentElement.classList.add('mac');
mount(getCurrentWindow().label === 'capture' ? Capture : Workspace, { target });
