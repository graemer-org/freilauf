import { describe, expect, it } from 'vitest';
import { applySettingsPatch } from '../../main/settings';
import { DEFAULT_SETTINGS } from '../../shared/contract';
import { OptimisticSettings } from './optimisticSettings';

function setup() {
  const settings = new OptimisticSettings();
  settings.confirm(DEFAULT_SETTINGS);
  const relay = () => settings.view!.watchRelay;
  return { settings, relay };
}
const ON = { watchRelay: { enabled: true } };
const NO_POWER = { watchRelay: { share: { power: false } } };

describe('OptimisticSettings', () => {
  it('knows nothing before the first settings arrive', () => {
    const settings = new OptimisticSettings();
    settings.begin(ON);
    expect(settings.view).toBeNull();
  });

  it('shows a change at once and keeps it when it is confirmed', () => {
    const { settings, relay } = setup();
    const settle = settings.begin(ON);
    expect(relay().enabled).toBe(true);
    const saved = applySettingsPatch(DEFAULT_SETTINGS, ON);
    settings.confirm(saved);
    expect(relay().enabled).toBe(true);
    settle(saved);
    expect(settings.view).toEqual(saved);
    expect(DEFAULT_SETTINGS.watchRelay.enabled).toBe(false);
  });

  it('does not bounce back when the answer comes before the report', () => {
    const { settings, relay } = setup();
    settings.begin(ON)(applySettingsPatch(DEFAULT_SETTINGS, ON));
    expect(relay().enabled).toBe(true);
  });

  it('keeps a second change while only the first is confirmed', () => {
    const { settings, relay } = setup();
    const first = settings.begin(ON);
    settings.begin(NO_POWER);
    const saved = applySettingsPatch(DEFAULT_SETTINGS, ON);
    settings.confirm(saved);
    first(saved);
    expect(relay()).toMatchObject({ enabled: true, share: { power: false } });
  });

  it('on, off again: an early confirmation of the first does not flip the switch', () => {
    const { settings, relay } = setup();
    settings.begin(ON);
    settings.begin({ watchRelay: { enabled: false } });
    settings.confirm(applySettingsPatch(DEFAULT_SETTINGS, ON));
    expect(relay().enabled).toBe(false);
  });

  it('takes a change back that could not be saved, and only that one', () => {
    const { settings, relay } = setup();
    const fail = settings.begin(ON);
    settings.begin(NO_POWER);
    fail();
    expect(relay()).toMatchObject({ enabled: false, share: { power: false } });
  });

  it('an old answer does not undo news from elsewhere', () => {
    const { settings, relay } = setup();
    const settle = settings.begin(ON);
    const saved = applySettingsPatch(DEFAULT_SETTINGS, ON);
    settings.confirm(applySettingsPatch(saved, { rider: { name: 'Anna' } }));
    settle(saved);
    expect(settings.view!.rider.name).toBe('Anna');
    expect(relay().enabled).toBe(true);
  });

  it('never shows a value that the store would reject', () => {
    const { settings } = setup();
    settings.begin({ rider: { ftpW: Number.NaN } });
    expect(settings.view!.rider.ftpW).toBe(DEFAULT_SETTINGS.rider.ftpW);
  });
});
