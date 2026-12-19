import { sql, type SQL, type SQLWrapper } from 'drizzle-orm';

type EnumName =
  | 'discipline'
  | 'gallery_state'
  | 'ledger_entry_type'
  | 'order_status'
  | 'participant_status'
  | 'photo_status'
  | 'payout_status'
  | 'tag_source'
  | 'tag_state';

export function enumEq(column: SQLWrapper, value: string, type: EnumName): SQL {
  return sql`${column} = cast(${value} as ${sql.raw(type)})`;
}

export function enumNe(column: SQLWrapper, value: string, type: EnumName): SQL {
  return sql`${column} <> cast(${value} as ${sql.raw(type)})`;
}

export function enumIn(column: SQLWrapper, values: readonly string[], type: EnumName): SQL {
  return sql`${column} in (${sql.join(
    values.map((value) => sql`cast(${value} as ${sql.raw(type)})`),
    sql`, `,
  )})`;
}
