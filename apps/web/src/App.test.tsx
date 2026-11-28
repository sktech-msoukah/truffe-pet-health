import { render, screen } from '@testing-library/react';
import { axe } from 'vitest-axe';
import { describe, expect, it } from 'vitest';
import { App } from './App.tsx';

describe('web scaffold', () => {
  it('[PLT-03] [PFR-020] [NFR-024] renders the placeholder shell with a main landmark and a heading', () => {
    render(<App />);

    expect(screen.getByRole('main')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Truffe' })).toBeInTheDocument();
  });

  it('[PLT-03] [PFR-020] has no axe violations', async () => {
    const { container } = render(<App />);

    expect(await axe(container)).toHaveNoViolations();
  });
});
