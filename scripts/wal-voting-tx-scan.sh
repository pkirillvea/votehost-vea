#!/bin/sh
# Counts voting transactions still readable in a Postgres data directory's pg_wal.
# Used by scripts/post-election-wal-scrub.sh. Read-only: copies pg_wal first.
#
# Run inside the postgres:16-alpine image (it has pg_waldump), with the database
# volume mounted read-only at /src:
#   docker run --rm -i -e VOTE=<relfilenode> -e VOTER=<relfilenode> \
#     -v <db volume>:/src:ro postgres:16-alpine sh -s < wal-voting-tx-scan.sh
#
# VOTE and VOTER are the relfilenodes the "Vote" and "Voter" tables had when the
# transactions were written (SELECT relfilenode FROM pg_class WHERE relname = ...).
# VOTE may list several, separated by spaces: each VACUUM FULL gives "Vote" a new
# file, and the close-time rewrite records the old one in the activity log.
# A voting transaction is one that committed, inserted "Vote" rows and updated a
# "Voter" row. Each file is decoded as the segment its own page header says it
# holds, so a recycled (renamed) file is decoded as the old segment it really is.
# MARKERS (optional) is an extended regex searched for in the raw bytes of each file.
# AFTER_SEGMENT (optional) is a WAL file name, e.g. the segment a WAL overwrite
# started in: files holding that segment or an older one are counted as "older".
: "${VOTE:?set VOTE}" "${VOTER:?set VOTER}"
W=/tmp/w; D=/tmp/d; mkdir -p $W $D
cp /src/pg_wal/0000* $W/
total=0; older=0
printf '%-26s %-26s %9s %8s %8s  %s\n' file holds_segment voting_tx commits markers 'voting tx by commit day'
for f in $W/0000*; do
  n=$(basename $f)
  hits=-; [ -n "$MARKERS" ] && hits=$(grep -a -o -E "$MARKERS" $f | wc -l)
  magic=$(od -An -t x2 -N2 $f | tr -d ' ')
  tli=$(od -An -t u4 -j4 -N4 $f | tr -d ' ')
  addr=$(od -An -t u8 -j8 -N8 $f | tr -d ' ')
  if [ "$addr" = 0 ] || [ "$magic" = 0000 ]; then
    printf '%-26s %-26s %9s %8s %8s\n' $n "(never written)" 0 0 "$hits"; continue
  fi
  seg=$((addr / 16777216)); real=$(printf '%08X%08X%08X' $tli $((seg / 256)) $((seg % 256)))
  rm -f $D/*; cp $f $D/$real
  pg_waldump -p $D $real 2>/dev/null > /tmp/dump.txt
  if [ -n "$AFTER_SEGMENT" ] && [ "$(printf '%s\n%s\n' "$real" "$AFTER_SEGMENT" | sort | tail -1)" = "$AFTER_SEGMENT" ]; then
    older=$((older + 1))
  fi
  res=$(awk -v votes="$VOTE" -v voter="/$VOTER " '
    BEGIN { nv = split(votes, vote, /[ ,]+/) }
    function isvote(line,   k) { for (k = 1; k <= nv; k++) if (vote[k] != "" && index(line, "/" vote[k] " ")) return 1; return 0 }
    { if (match($0, /tx: +[0-9]+/)) { t=substr($0, RSTART, RLENGTH); sub(/tx: +/, "", t) } else next }
    /rmgr: Heap2? / && /desc: (INSERT|MULTI_INSERT)/ && isvote($0) { ins[t]=1 }
    /rmgr: Heap / && /desc: (HOT_UPDATE|UPDATE)/ && index($0, voter) { upd[t]=1 }
    /desc: COMMIT/ { d=$0; sub(/.*desc: COMMIT /, "", d); com[t]=substr(d,1,10); nc++ }
    END { n=0; split("", days); for (t in ins) if ((t in upd) && (t in com)) { n++; days[com[t]]++ }
          out=n " " nc+0; for (k in days) out=out " " k "x" days[k]; print out }' /tmp/dump.txt)
  vt=${res%% *}; rest=${res#* }; cm=${rest%% *}; days=$(echo "$rest" | cut -s -d' ' -f2-)
  total=$((total + vt))
  printf '%-26s %-26s %9s %8s %8s  %s\n' $n $real $vt $cm "$hits" "$days"
done
[ -n "$AFTER_SEGMENT" ] && echo "OLDER files holding $AFTER_SEGMENT or earlier: $older"
echo "TOTAL voting transactions readable in pg_wal: $total"
