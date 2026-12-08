import {describe, expect, it} from 'vitest';
import {PAID_PLANS, PLANS, canFindLeads, hasUpgrade, planLabel, planPrice, showsPlanPicker} from './plans';

// Pins the Dec 2026 price list. The numbers must match apply_plan_entitlements
// in supabase/migrations/20261208200000_pricing_0_20_100_200.sql.
describe('plans', () => {
  it('sells $0 / $20 / $100 / $200 as Free, Starter, Team, Business', () => {
    expect(Object.values(PLANS).map((p) => [p.key, p.label, p.priceMonthly])).toEqual([
      ['free', 'Free', 0],
      ['base', 'Starter', 20],
      ['pro', 'Team', 100],
      ['team', 'Business', 200],
    ]);
    expect(PAID_PLANS.map((p) => p.key)).toEqual(['base', 'pro', 'team']);
  });

  it('matches the SQL limits', () => {
    expect(Object.values(PLANS).map((p) => [p.key, p.profiles, p.seats, p.automations])).toEqual([
      ['free', 5, 1, 2],
      ['base', 50, 1, 10],
      ['pro', 300, 10, 10],
      ['team', 1000, 25, 100],
    ]);
  });

  it('no longer says Enterprise anywhere', () => {
    for (const p of Object.values(PLANS)) {
      expect(`${p.label} ${p.tagline} ${p.features.join(' ')} ${p.ribbon ?? ''}`).not.toMatch(/enterprise/i);
    }
  });

  it('labels and upgrades', () => {
    expect(planLabel('team')).toBe('Business');
    expect(planLabel('base')).toBe('Starter');
    expect(planPrice('pro')).toBe(100);
    expect(hasUpgrade('pro')).toBe(true);
    expect(hasUpgrade('team')).toBe(false);
    expect(showsPlanPicker('free')).toBe(true);
  });

  it('runs the lead finder on every plan, Free included', () => {
    for (const k of ['free', 'base', 'pro', 'team', 'enterprise']) expect(canFindLeads(k)).toBe(true);
    expect(canFindLeads(undefined)).toBe(false);
    expect(canFindLeads('nonsense')).toBe(false);
    expect(PLANS.free.features.join(' ')).toMatch(/\$5 free credit/);
  });
});
