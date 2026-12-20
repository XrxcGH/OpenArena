import type { AnyEnvelope, LogOpened } from '@fieldside/event-log';
import type { MetaSlice } from '@fieldside/domain';

export function metaSlice(slice: MetaSlice, ev: AnyEnvelope): MetaSlice {
  const next: MetaSlice = { ...slice, stream: ev.stream, lastSeq: ev.seq, lastEventId: ev.id, lastAt: ev.at, program: ev.program, eventKey: ev.eventKey };
  if (ev.type === 'log.opened') {
    const data = ev.data as unknown as LogOpened;
    next.logMode = data.mode;
    next.writerVersion = data.writerVersion;
  }
  return next;
}
