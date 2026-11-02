#!/usr/bin/env python3
"""Read-only diagnostic: print all point balances for every student."""
from server import DB_PATH, connect, read_state


def main():
    con = connect()
    try:
        state = read_state(con)
    finally:
        con.close()

    rounds = state['rounds']
    active = next((r for r in rounds if r['status'] == 'active'), None)
    if active is None and rounds:
        active = rounds[0]
    round_id = active['id'] if active else None

    print('Student | Current personal points | All-time personal points | Honor points')
    for student in state['students']:
        personal = 0
        personal_all = 0
        honor = 0
        for record in state['records']:
            if record['kind'] != 'score' or record['sid'] != student['sid']:
                continue
            delta = record['delta']
            if record['dim'] == 'personal':
                personal_all += delta
                if round_id is not None and record['roundId'] == round_id:
                    personal += delta
            elif record['dim'] == 'honor':
                honor += delta
        print('%s | %s | %s | %s' % (student['name'], personal, personal_all, honor))

    return 0


if __name__ == '__main__':
    raise SystemExit(main())
