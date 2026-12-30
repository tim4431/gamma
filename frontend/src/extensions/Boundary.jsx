import React from "react";

// Keeps a failure while drawing somebody else's content to its own place:
// `fallback` takes it, and the rest of Gamma stays.
export default class Boundary extends React.Component {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error) { this.props.onError?.(error); }
  render() { return this.state.failed ? this.props.fallback : this.props.children; }
}
