import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { settleTransform } from '../../gestures/gestureMath';

function transitionEnd(propertyName: string): Event {
  const event = new Event('transitionend', { bubbles: true });
  Object.defineProperty(event, 'propertyName', { value: propertyName });
  return event;
}

describe('settleTransform', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({ matches: false }) as MediaQueryList),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('ignores bubbled child transitionend and non-transform properties, then finishes on own transform end', () => {
    const parent = document.createElement('div');
    const child = document.createElement('span');
    parent.append(child);
    document.body.append(parent);

    const onDone = vi.fn();
    const cancel = settleTransform(parent, 'translate3d(0, 0, 0)', onDone);

    child.dispatchEvent(transitionEnd('transform'));
    expect(onDone).not.toHaveBeenCalled();

    parent.dispatchEvent(transitionEnd('opacity'));
    expect(onDone).not.toHaveBeenCalled();

    parent.dispatchEvent(transitionEnd('transform'));
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(parent).toHaveStyle({ transition: '' });

    cancel();
    parent.remove();
  });
});
