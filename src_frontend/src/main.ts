import { mount } from 'svelte';
import App from './ui/App.svelte';

const target = document.getElementById('app');
if (!target) {
    throw new Error('Missing application root');
}

mount(App, { target });
