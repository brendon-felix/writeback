import { mount } from 'svelte';
import Workspace from './Workspace.svelte';
import './styles.css';

const target = document.getElementById('app')!;
const mac = /Mac/.test(navigator.platform);
if (mac) document.documentElement.classList.add('mac');
if (/Windows/i.test(navigator.userAgent)) document.documentElement.classList.add('windows');
mount(Workspace, { target });
