import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { App } from './App';

describe('App', () => {
  it('renders the shell with shared code wired in', () => {
    render(<App />);
    expect(screen.getByRole('heading', { name: 'Attloc' })).toBeDefined();
    expect(screen.getByTestId('money').textContent).toBe('₹12,000');
  });
});
