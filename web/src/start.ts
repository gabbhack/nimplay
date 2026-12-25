import { mount } from 'svelte';
import Playground from './ui/Playground.svelte';

import './ui/styles.css';
import './ui/runtime.css';
import './ui/projects.css';
import './ui/examples.css';
import './ui/diff.css';
import './ui/regression.css';
import './ui/navigation.css';
import './ui/commands.css';

mount(Playground, { target: document.body });
document.getElementById('fallback')?.remove();
