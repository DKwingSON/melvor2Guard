'use strict';
/** Capture console output from legacy command handlers without touching stdout. */
const { format } = require('node:util');

const METHODS = ['log', 'info', 'warn', 'error', 'debug'];

function installCapture() {
  const lines = [];
  const saved = {};
  for (const name of METHODS) {
    saved[name] = console[name];
    console[name] = (...args) => {
      lines.push(format(...args));
    };
  }
  return {
    lines,
    restore() {
      for (const name of METHODS) console[name] = saved[name];
    },
  };
}

function captureOutput(fn) {
  const capture = installCapture();
  try {
    const value = fn();
    return { value, output: capture.lines.join('\n') };
  } finally {
    capture.restore();
  }
}

async function captureOutputAsync(fn) {
  const capture = installCapture();
  try {
    const value = await fn();
    return { value, output: capture.lines.join('\n') };
  } finally {
    capture.restore();
  }
}

module.exports = { captureOutput, captureOutputAsync };
