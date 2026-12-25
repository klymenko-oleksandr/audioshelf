'use client';

import { useEffect } from 'react';
import { startPlayCounter } from '../client/browser';

/** Counts plays while the listener app is open (for "Most popular"). Renders nothing. */
export function PlayCounter() {
  useEffect(() => startPlayCounter(), []);
  return null;
}
