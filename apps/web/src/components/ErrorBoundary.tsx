import { Component, type ReactNode } from 'react';

interface Props { children: ReactNode }
interface State { error: Error | null }

/** 全局错误边界：捕获渲染异常，显示可恢复的错误页而非白屏 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: unknown) {
    console.error('[ErrorBoundary]', error, info);
  }

  render() {
    if (this.state.error) {
      return (
        <div style={{ display: 'grid', placeItems: 'center', minHeight: '100vh', padding: 24, textAlign: 'center' }}>
          <div style={{ maxWidth: 480 }}>
            <h2 style={{ marginBottom: 8 }}>页面渲染出错</h2>
            <pre style={{ fontSize: 12, color: '#c0392b', whiteSpace: 'pre-wrap', background: '#fdf0ef', padding: 12, borderRadius: 8, textAlign: 'left' }}>
              {this.state.error.message}
            </pre>
            <div style={{ marginTop: 16, display: 'flex', gap: 8, justifyContent: 'center' }}>
              <button className="btn btn-primary" onClick={() => this.setState({ error: null })}>重试渲染</button>
              <button className="btn" onClick={() => location.reload()}>刷新页面</button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
