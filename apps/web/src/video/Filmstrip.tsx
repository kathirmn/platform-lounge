import { Component, createRef, type ReactNode } from 'react';
import { flipFrames } from '../profile/settings';

type Props = { mode: string; children: ReactNode };

// Measure before React commits the new layout, including updates triggered by remote hosts.
export class Filmstrip extends Component<Props> {
  private node = createRef<HTMLDivElement>();
  getSnapshotBeforeUpdate(previous: Props) {
    return previous.mode !== this.props.mode ? this.node.current?.getBoundingClientRect() : null;
  }
  componentDidUpdate(_: Props, __: unknown, from?: DOMRect | null) {
    const el = this.node.current;
    if (!from || !el) return;
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    el.animate(flipFrames(from, el.getBoundingClientRect(), reduced), {
      duration: reduced ? 150 : 350, easing: 'cubic-bezier(.22,1,.36,1)',
    });
  }
  render() {
    return <div ref={this.node} className={this.props.mode === 'hangout' ? 'filmstrip squad' : 'filmstrip'}>
      {this.props.children}
    </div>;
  }
}
