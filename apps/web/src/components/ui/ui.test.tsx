import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState, type ReactElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import {
  Alert,
  AuthCard,
  Banner,
  Button,
  Checkbox,
  FormErrorSummary,
  OtpInput,
  PasswordField,
  PasswordRules,
  TextField,
} from './index.ts';

function Otp(): ReactElement {
  const [v, setV] = useState('');
  return <OtpInput label="Code" value={v} onValueChange={setV} />;
}

describe('Button', () => {
  it('[FR-037] [NFR-022] renders a 44 px typed button, keyboard-activatable, axe clean', async () => {
    const onClick = vi.fn();
    const { container } = render(<Button onClick={onClick}>Save</Button>);
    const btn = screen.getByRole('button', { name: 'Save' });
    expect(btn).toHaveAttribute('type', 'button');
    expect(btn).toHaveClass('ui-button--primary');
    await userEvent.tab();
    expect(btn).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[FR-037] loading sets aria-busy, announces the label and ignores clicks', async () => {
    const onClick = vi.fn();
    const { container } = render(
      <Button loading loadingLabel="Please wait" onClick={onClick}>
        Send
      </Button>,
    );
    const btn = screen.getByRole('button', { name: /Send/ });
    expect(btn).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByText('Please wait')).toBeInTheDocument();
    await userEvent.click(btn);
    expect(onClick).not.toHaveBeenCalled();
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('TextField', () => {
  it('[FR-002] [NFR-022] wires label, hint and error with aria-describedby and aria-invalid', async () => {
    const { container } = render(
      <TextField
        label="Email"
        hint="We never share it"
        error="Enter a valid email"
        autoComplete="email"
        requiredMarker="*"
        required
      />,
    );
    const input = screen.getByLabelText(/Email/);
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAttribute('autocomplete', 'email');
    expect(input).toHaveAccessibleDescription('We never share it Enter a valid email');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[FR-002] has no aria-invalid or description without hint/error', () => {
    render(<TextField label="Name" />);
    const input = screen.getByLabelText('Name');
    expect(input).not.toHaveAttribute('aria-invalid');
    expect(input).not.toHaveAttribute('aria-describedby');
  });
});

describe('PasswordField', () => {
  it('[FR-002] toggles visibility with an accessible, pressed-state button and keeps autocomplete', async () => {
    const { container } = render(
      <PasswordField
        label="Password"
        autoComplete="new-password"
        showLabel="Show password"
        hideLabel="Hide password"
      />,
    );
    const input = screen.getByLabelText('Password');
    expect(input).toHaveAttribute('type', 'password');
    expect(input).toHaveAttribute('autocomplete', 'new-password');
    const toggle = screen.getByRole('button', { name: 'Show password' });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await userEvent.click(toggle);
    expect(input).toHaveAttribute('type', 'text');
    expect(screen.getByRole('button', { name: 'Hide password' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[FR-002] supports current-password autocomplete', () => {
    render(
      <PasswordField
        label="Password"
        autoComplete="current-password"
        showLabel="Show"
        hideLabel="Hide"
      />,
    );
    expect(screen.getByLabelText('Password')).toHaveAttribute('autocomplete', 'current-password');
  });
});

describe('PasswordRules', () => {
  const rules = [
    { id: 'len', label: '12+ characters', met: true },
    { id: 'letter', label: 'A letter', met: false },
    { id: 'digit', label: 'A digit', met: false },
  ];

  it('[FR-002] [CL-05] shows each rule with text status (not colour only) in a polite live list', async () => {
    const { container } = render(
      <PasswordRules
        title="Your password needs"
        rules={rules}
        metLabel="met"
        unmetLabel="not met"
      />,
    );
    const list = screen.getByRole('list', { name: 'Your password needs' });
    expect(list).toHaveAttribute('aria-live', 'polite');
    const items = screen.getAllByRole('listitem');
    expect(items).toHaveLength(3);
    expect(items[0]).toHaveTextContent('12+ characters');
    expect(items[0]).toHaveTextContent('met');
    expect(items[1]).toHaveTextContent('not met');
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('Checkbox', () => {
  it('[FR-001] shows error state, required marker, and links the error', async () => {
    const onChange = vi.fn();
    const { container } = render(
      <Checkbox
        label="I accept the terms"
        error="You must accept"
        requiredMarker="*"
        required
        onChange={onChange}
      />,
    );
    const box = screen.getByRole('checkbox', { name: /I accept the terms/ });
    expect(box).toBeRequired();
    expect(box).toHaveAttribute('aria-invalid', 'true');
    expect(box).toHaveAccessibleDescription('You must accept');
    await userEvent.tab();
    await userEvent.keyboard(' ');
    expect(onChange).toHaveBeenCalled();
    expect(box).toBeChecked();
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('OtpInput', () => {
  it('[FR-004] [FR-009] is one numeric one-time-code input limited to 6 digits', async () => {
    const { container } = render(<Otp />);
    const input = screen.getByLabelText('Code');
    expect(input).toHaveAttribute('inputmode', 'numeric');
    expect(input).toHaveAttribute('autocomplete', 'one-time-code');
    expect(input).toHaveAttribute('maxlength', '6');
    await userEvent.type(input, '12a34 5678');
    expect(input).toHaveValue('123456');
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('Alert and Banner', () => {
  it('[FR-001] Alert uses role=alert for danger and role=status otherwise, with a title', async () => {
    const { container } = render(
      <>
        <Alert tone="danger" title="Failed">
          Try again
        </Alert>
        <Alert tone="success">Done</Alert>
      </>,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Failed');
    expect(screen.getByRole('status')).toHaveTextContent('Done');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[FR-039] Banner is a named live region with an optional action', async () => {
    const { container } = render(
      <Banner label="Connection" tone="warning" action={<Button variant="secondary">Retry</Button>}>
        You are offline
      </Banner>,
    );
    expect(screen.getByRole('status', { name: 'Connection' })).toHaveTextContent('You are offline');
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('FormErrorSummary', () => {
  it('[FR-002] [NFR-022] takes focus on submit errors and links each entry to its field', async () => {
    const { container, rerender } = render(
      <>
        <TextField label="Email" id="email" />
        <FormErrorSummary
          title="Fix these"
          errors={[{ fieldId: 'email', message: 'Email is required' }]}
          focusSignal={0}
        />
      </>,
    );
    expect(screen.getByRole('alert')).not.toHaveFocus();
    rerender(
      <>
        <TextField label="Email" id="email" />
        <FormErrorSummary
          title="Fix these"
          errors={[{ fieldId: 'email', message: 'Email is required' }]}
          focusSignal={1}
        />
      </>,
    );
    expect(screen.getByRole('alert')).toHaveFocus();
    await userEvent.click(screen.getByRole('link', { name: 'Email is required' }));
    expect(screen.getByLabelText('Email')).toHaveFocus();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[FR-002] renders nothing without errors', () => {
    const { container } = render(<FormErrorSummary title="Fix these" errors={[]} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('AuthCard', () => {
  it('[FR-037] [NFR-022] is a labelled section with an h1, intro and footer, axe clean', async () => {
    const { container } = render(
      <AuthCard title="Sign in" intro="Welcome back" footer={<a href="/forgot">Forgot?</a>}>
        <form>
          <TextField label="Email" />
        </form>
      </AuthCard>,
    );
    expect(screen.getByRole('region', { name: 'Sign in' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Sign in' })).toBeInTheDocument();
    expect(screen.getByText('Welcome back')).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });
});
