import { l as live } from './live-BORy8PKv.js';
import { r as render, l as load } from './offline-VXfuVNh3.js';

function defineProcessor(spec) {
  return {
    spec,
    load: () => load(spec),
    render: (options) => render(spec, options),
    live: (context, options) => live(spec, context, options)
  };
}

export { defineProcessor as d };
