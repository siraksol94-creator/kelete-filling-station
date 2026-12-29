// The station's date and time right now, kept current while it is on screen.
import React, { useEffect, useState } from 'react';
import { fmtWhen } from './forecourt';

const now = () => fmtWhen(new Date().toISOString());

export default function TimeNow() {
  const [text, setText] = useState(now);
  useEffect(() => {
    const timer = setInterval(() => setText(now()), 5000);
    return () => clearInterval(timer);
  }, []);
  return <strong>{text}</strong>;
}
