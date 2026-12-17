/**
 * The fold strips (2026-10-20), and the boxed strip Settings ▸ Accounts opens an
 * account into (steady-console phase 28): the box's head says its name and its
 * summary, and a head pressed opens its body.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { expectNoAxeViolations } from '@/test/axe';
import { Accordion, AccordionItem } from './accordion';

describe('a boxed fold', () => {
  it('is a box with its glyph, its name, its summary and the chevron last; its head opens its body', async () => {
    const { container } = render(
      <Accordion defaultValue={['login']}>
        <AccordionItem boxed value="login" section="login" icon={<svg />} label="Login" summary="Signed in">
          Signed in until 1 Jan 2027
        </AccordionItem>
        <AccordionItem boxed value="identity" label="Identity" summary="Subscription, Max 20×">
          the id
        </AccordionItem>
      </Accordion>,
    );
    const [login, identity] = [...container.querySelectorAll('[data-boxed]')];
    expect(login!.getAttribute('data-section')).toBe('login');
    expect(login).toHaveTextContent('Signed in until 1 Jan 2027');
    expect(identity).not.toHaveTextContent('the id');
    const head = screen.getByRole('button', { name: /^Identity/ });
    expect(head).toHaveAccessibleName(/Subscription, Max 20×$/);
    expect(head).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(head);
    expect(head).toHaveAttribute('aria-expanded', 'true');
    expect(identity).toHaveTextContent('the id');
    await expectNoAxeViolations(container);
  });
});
