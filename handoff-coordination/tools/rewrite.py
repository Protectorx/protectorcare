#!/usr/bin/env python3
"""PL/pgSQL-aware rewriter for NULL-safe failure accumulators (task #6).

Transforms (see SPEC.md):
  A  final check  `if acc <> '' then ... raise exception '...%', acc; ... end if;`
       -> `if acc is distinct from '' then ... raise exception '...%', coalesce(acc, '<a failure message contained NULL; see the suite>'); ...`
     (`!=` is handled like `<>`).
  B  append       `acc := acc || <expr>;`
       -> `acc := acc || coalesce(<expr>, '[<suite file>:<line> failure (message had a NULL part)]');`
     An append whose <expr> is already a single top-level `coalesce(..., '<string literal>')` is left alone
     (that is also what makes the rewrite idempotent).

The rewrite is token based: a real lexer for the PostgreSQL / PL/pgSQL surface syntax ('...' with ''
escapes, E'...' with backslash escapes, U&'...', B'/X'/N' strings, "quoted identifiers", $tag$ dollar quotes,
-- and nested /* */ comments, psql backslash meta-commands, PG's operator-lexing rule). Every dollar-quoted
body is lexed recursively as code when it lexes cleanly (DO bodies, function bodies, EXECUTE'd DO blocks);
a dollar-quoted body that does not lex as code (e.g. prose with an apostrophe) is treated as an opaque
string. Only insertions are made (plus the `<>`/`!=` -> `is distinct from` replacement), so the output is
byte-identical to the input outside the intended edits; no newline is ever inserted, so line numbers hold.

Accumulators: a variable is a failure accumulator when it is self-appended (`x := x || ...`), is not
declared with an array type, and is compared to '' somewhere (or is one of the default names fails/v_fail).
Array builders such as `v_dd uuid[] := '{}'; v_dd := v_dd || v_d;` are reported but never touched.

Usage:
  rewrite.py --apply  [--transforms A,B] FILE...     rewrite in place
  rewrite.py --out DIR [--transforms A,B] FILE...    write transformed copies to DIR/<basename>
  rewrite.py --check  FILE...                        exit 1 and list unwrapped appends / unsafe final checks
  rewrite.py --inventory FILE...                     JSON inventory of accumulators and sites
  rewrite.py --selftest
"""
import json
import os
import re
import sys

NULL_FINAL_MSG = "<a failure message contained NULL; see the suite>"
DEFAULT_ACCS = {"fails", "v_fail"}


def label_for(suite, line):
    return "[%s:%d failure (message had a NULL part)]" % (suite, line)


# ----------------------------------------------------------------------------------------------- lexer
class LexError(Exception):
    pass


class Tok(object):
    __slots__ = ("kind", "start", "end", "text", "low")

    def __init__(self, kind, start, end, text):
        self.kind = kind      # ws comment str dollar ident qident num op punct param meta other
        self.start = start
        self.end = end
        self.text = text
        self.low = text.lower() if kind == "ident" else text

    def __repr__(self):
        return "Tok(%s,%r@%d)" % (self.kind, self.text, self.start)


OP_CHARS = set("+-*/<>=~!@#%^&|`?")
IDENT_START = re.compile(r"[A-Za-z_\u0080-\uffff]")
IDENT_RE = re.compile(r"[A-Za-z_\u0080-\uffff][A-Za-z0-9_$\u0080-\uffff]*")
DOLLAR_TAG_RE = re.compile(r"\$([A-Za-z_\u0080-\uffff][A-Za-z0-9_\u0080-\uffff]*)?\$")
NUM_RE = re.compile(r"(?:\d[\d_]*(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?")
PARAM_RE = re.compile(r"\$\d+")


def _scan_std_string(s, i):
    """s[i] == "'" ; return index just past the closing quote ('' is an escaped quote)."""
    j = i + 1
    n = len(s)
    while True:
        k = s.find("'", j)
        if k < 0:
            raise LexError("unterminated string literal at offset %d" % i)
        if k + 1 < n and s[k + 1] == "'":
            j = k + 2
            continue
        return k + 1


def _scan_e_string(s, i):
    """s[i] == "'" of an E'...' string: backslash escapes and '' both escape."""
    j = i + 1
    n = len(s)
    while j < n:
        c = s[j]
        if c == "\\":
            j += 2
            continue
        if c == "'":
            if j + 1 < n and s[j + 1] == "'":
                j += 2
                continue
            return j + 1
        j += 1
    raise LexError("unterminated E'' string literal at offset %d" % i)


def lex(s, start=0, end=None, toplevel=False):
    """Lex s[start:end]; returns a list of Tok with absolute offsets."""
    if end is None:
        end = len(s)
    toks = []
    i = start
    at_line_start = True
    while i < end:
        c = s[i]
        # whitespace
        if c in " \t\r\n\f\v":
            j = i
            while j < end and s[j] in " \t\r\n\f\v":
                j += 1
            toks.append(Tok("ws", i, j, s[i:j]))
            if "\n" in s[i:j]:
                at_line_start = True
            i = j
            continue
        # psql meta-command (only at file level, at the start of a line)
        if toplevel and c == "\\" and at_line_start:
            j = s.find("\n", i, end)
            j = end if j < 0 else j
            toks.append(Tok("meta", i, j, s[i:j]))
            i = j
            continue
        at_line_start = False
        # comments
        if c == "-" and s.startswith("--", i):
            j = s.find("\n", i, end)
            j = end if j < 0 else j
            toks.append(Tok("comment", i, j, s[i:j]))
            i = j
            continue
        if c == "/" and s.startswith("/*", i):
            depth = 0
            j = i
            while j < end:
                if s.startswith("/*", j):
                    depth += 1
                    j += 2
                elif s.startswith("*/", j):
                    depth -= 1
                    j += 2
                    if depth == 0:
                        break
                else:
                    j += 1
            if depth != 0:
                raise LexError("unterminated /* comment at offset %d" % i)
            toks.append(Tok("comment", i, j, s[i:j]))
            i = j
            continue
        # strings
        if c == "'":
            j = _scan_std_string(s, i)
            if j > end:
                raise LexError("string runs past region end at offset %d" % i)
            toks.append(Tok("str", i, j, s[i:j]))
            i = j
            continue
        # identifiers (and prefixed strings E'..' B'..' X'..' N'..' U&'..')
        if IDENT_START.match(c):
            m = IDENT_RE.match(s, i, end)
            j = m.end()
            word = s[i:j]
            lw = word.lower()
            if j < end and s[j] == "'" and lw in ("e", "b", "x", "n"):
                k = _scan_e_string(s, j) if lw == "e" else _scan_std_string(s, j)
                toks.append(Tok("str", i, k, s[i:k]))
                i = k
                continue
            if lw == "u" and s.startswith("&'", j):
                k = _scan_std_string(s, j + 1)
                toks.append(Tok("str", i, k, s[i:k]))
                i = k
                continue
            if lw == "u" and s.startswith('&"', j):
                k = s.find('"', j + 2)
                while k >= 0 and k + 1 < end and s[k + 1] == '"':
                    k = s.find('"', k + 2)
                if k < 0:
                    raise LexError("unterminated U&\"\" identifier at offset %d" % i)
                toks.append(Tok("qident", i, k + 1, s[i:k + 1]))
                i = k + 1
                continue
            toks.append(Tok("ident", i, j, word))
            i = j
            continue
        # quoted identifier
        if c == '"':
            j = i + 1
            while True:
                k = s.find('"', j, end)
                if k < 0:
                    raise LexError('unterminated quoted identifier at offset %d' % i)
                if k + 1 < end and s[k + 1] == '"':
                    j = k + 2
                    continue
                break
            toks.append(Tok("qident", i, k + 1, s[i:k + 1]))
            i = k + 1
            continue
        # dollar quotes / positional params
        if c == "$":
            m = DOLLAR_TAG_RE.match(s, i, end)
            if m:
                tag = m.group(0)
                k = s.find(tag, m.end(), end)
                if k < 0:
                    raise LexError("unterminated dollar quote %s at offset %d" % (tag, i))
                j = k + len(tag)
                toks.append(Tok("dollar", i, j, s[i:j]))
                i = j
                continue
            m = PARAM_RE.match(s, i, end)
            if m:
                toks.append(Tok("param", i, m.end(), m.group(0)))
                i = m.end()
                continue
            toks.append(Tok("other", i, i + 1, c))
            i += 1
            continue
        # numbers
        if c.isdigit() or (c == "." and i + 1 < end and s[i + 1].isdigit()):
            m = NUM_RE.match(s, i, end)
            toks.append(Tok("num", i, m.end(), m.group(0)))
            i = m.end()
            continue
        # := and ::
        if c == ":":
            if s.startswith(":=", i):
                toks.append(Tok("op", i, i + 2, ":="))
                i += 2
                continue
            if s.startswith("::", i):
                toks.append(Tok("punct", i, i + 2, "::"))
                i += 2
                continue
            toks.append(Tok("punct", i, i + 1, ":"))
            i += 1
            continue
        # operators (PostgreSQL scan.l rule)
        if c in OP_CHARS:
            j = i
            while j < end and s[j] in OP_CHARS:
                if j > i and (s.startswith("--", j) or s.startswith("/*", j)):
                    break
                j += 1
            op = s[i:j]
            if len(op) > 1 and not any(ch in "~!@#%^&|`?" for ch in op):
                while len(op) > 1 and op[-1] in "+-":
                    op = op[:-1]
            toks.append(Tok("op", i, i + len(op), op))
            i += len(op)
            continue
        if c in "()[],;.":
            toks.append(Tok("punct", i, i + 1, c))
            i += 1
            continue
        toks.append(Tok("other", i, i + 1, c))
        i += 1
    return toks


def dollar_body(tok):
    """(body_start, body_end) of a dollar-quoted token."""
    tag_len = tok.text.index("$", 1) + 1
    return tok.start + tag_len, tok.end - tag_len


class Region(object):
    """A code context: the file level, or the body of a dollar-quoted block that lexes as code."""

    def __init__(self, toks, depth, owner=None):
        self.toks = toks                                       # all tokens incl. ws/comments
        self.sig = [t for t in toks if t.kind not in ("ws", "comment", "meta")]
        self.depth = depth
        self.owner = owner                                     # the dollar token, or None
        self.children = []


def build_regions(s):
    """Lex the whole file, recursing into dollar bodies. Returns (all_regions, opaque_dollars)."""
    root = Region(lex(s, toplevel=True), 0)
    regions = [root]
    opaque = []
    stack = [root]
    while stack:
        reg = stack.pop()
        for t in reg.sig:
            if t.kind != "dollar":
                continue
            b0, b1 = dollar_body(t)
            try:
                sub = Region(lex(s, b0, b1), reg.depth + 1, owner=t)
            except LexError as e:
                opaque.append((t, str(e)))
                continue
            reg.children.append(sub)
            regions.append(sub)
            stack.append(sub)
    regions.sort(key=lambda r: (r.toks[0].start if r.toks else (r.owner.start if r.owner else 0)))
    return regions, opaque


def line_of(s, pos, _cache={}):
    key = id(s)
    nl = _cache.get(key)
    if nl is None or nl[0] is not s:
        idx = [m.start() for m in re.finditer("\n", s)]
        nl = (s, idx)
        _cache.clear()
        _cache[key] = nl
    import bisect
    return bisect.bisect_right(nl[1], pos - 1) + 1


# ------------------------------------------------------------------------------------------- analysis
STMT_BOUNDARY = {";", "then", "else", "loop", "begin", "declare", ">>"}
ARRAY_DECL = "array"


def _is_ident(t, name=None):
    return t is not None and t.kind == "ident" and (name is None or t.low == name)


def find_matching(sig, i):
    """sig[i] is '(' or '['; return index of the matching closer."""
    opener = sig[i].text
    closer = ")" if opener == "(" else "]"
    depth = 0
    for j in range(i, len(sig)):
        tx = sig[j].text if sig[j].kind == "punct" else None
        if tx in ("(", "["):
            depth += 1
        elif tx in (")", "]"):
            depth -= 1
            if depth == 0:
                if tx != closer:
                    raise LexError("mismatched bracket at offset %d" % sig[j].start)
                return j
    raise LexError("unbalanced %s at offset %d" % (opener, sig[i].start))


def statement_end(sig, i):
    """Index of the ';' ending the statement that contains sig[i] (paren depth 0)."""
    depth = 0
    for j in range(i, len(sig)):
        t = sig[j]
        if t.kind == "punct":
            if t.text in ("(", "["):
                depth += 1
            elif t.text in (")", "]"):
                depth -= 1
            elif t.text == ";" and depth == 0:
                return j
    return None


def decl_types(regions):
    """name -> set of 'text' | 'array' | 'other' from DECLARE-style `name type` pairs."""
    out = {}
    for reg in regions:
        sig = reg.sig
        for i in range(1, len(sig) - 1):
            t = sig[i]
            if t.kind != "ident":
                continue
            prev = sig[i - 1]
            if not (prev.kind == "punct" and prev.text == ";" or _is_ident(prev, "declare")):
                continue
            ty = sig[i + 1]
            if ty.kind != "ident" or ty.low in ("constant",):
                continue
            k = i + 2
            # multi-word types: character varying, double precision, timestamp with time zone ...
            while k < len(sig) and sig[k].kind == "ident" and sig[k].low in ("varying", "precision", "with", "without", "time", "zone"):
                k += 1
            if k < len(sig) and sig[k].kind == "punct" and sig[k].text == "(":
                k = find_matching(sig, k) + 1
            is_array = k < len(sig) and sig[k].kind == "punct" and sig[k].text == "["
            if is_array or (k < len(sig) and _is_ident(sig[k], "array")):
                kind = "array"
            elif ty.low in ("text", "varchar", "character", "citext", "bpchar"):
                kind = "text"
            else:
                kind = "other"
            out.setdefault(t.low, set()).add(kind)
    return out


def self_append_sites(reg):
    """Yield (i_acc, i_op, i_expr0, i_semi) for `x := x || expr;` in a region."""
    sig = reg.sig
    n = len(sig)
    for i in range(n - 3):
        a = sig[i]
        if a.kind != "ident":
            continue
        op = sig[i + 1]
        if not (op.kind == "op" and op.text in (":=", "=")):
            continue
        if op.text == "=":
            prev = sig[i - 1] if i > 0 else None
            if prev is not None and not ((prev.kind == "punct" and prev.text == ";") or
                                         (prev.kind == "ident" and prev.low in STMT_BOUNDARY) or
                                         (prev.kind == "op" and prev.text == ">>")):
                continue
        if i > 0 and sig[i - 1].kind == "punct" and sig[i - 1].text == ".":
            continue
        b = sig[i + 2]
        if not (b.kind == "ident" and b.low == a.low):
            continue
        if i + 3 < n and sig[i + 3].kind == "punct" and sig[i + 3].text == ".":
            continue
        cat = sig[i + 3]
        if not (cat.kind == "op" and cat.text == "||"):
            continue
        semi = statement_end(sig, i + 4)
        if semi is None or semi == i + 4:
            raise LexError("append at offset %d has no terminating ';'" % a.start)
        yield i, i + 1, i + 4, semi


def detect_accumulators(regions):
    """Returns (failure_accs:set, array_builders:set, info:dict name->detail)."""
    types = decl_types(regions)
    appended = {}
    compared = set()
    for reg in regions:
        for i, _, _, _ in self_append_sites(reg):
            appended[reg.sig[i].low] = appended.get(reg.sig[i].low, 0) + 1
        sig = reg.sig
        for i in range(len(sig) - 2):
            if sig[i].kind == "ident" and sig[i + 1].kind == "op" and sig[i + 1].text in ("<>", "!=") \
                    and sig[i + 2].kind == "str" and sig[i + 2].text == "''":
                compared.add(sig[i].low)
            if sig[i].kind == "ident" and i + 4 < len(sig) and _is_ident(sig[i + 1], "is") and \
                    _is_ident(sig[i + 2], "distinct") and _is_ident(sig[i + 3], "from") and \
                    sig[i + 4].kind == "str" and sig[i + 4].text == "''":
                compared.add(sig[i].low)
    accs, arrays, info = set(), set(), {}
    for name in set(appended) | (compared & DEFAULT_ACCS):
        ty = types.get(name, set())
        if "array" in ty:
            arrays.add(name)
            info[name] = {"kind": "array-builder (skipped)", "decl": sorted(ty), "appends": appended.get(name, 0)}
            continue
        if name in compared or name in DEFAULT_ACCS:
            accs.add(name)
            info[name] = {"kind": "failure-accumulator", "decl": sorted(ty), "appends": appended.get(name, 0),
                          "checked": name in compared}
        else:
            info[name] = {"kind": "self-append, never compared to '' (skipped)", "decl": sorted(ty),
                          "appends": appended.get(name, 0)}
    return accs, arrays, info


def already_wrapped(sig, e0, e1):
    """sig[e0:e1+1] is exactly coalesce( ..., '<literal>' )."""
    if not (_is_ident(sig[e0], "coalesce") and e0 + 1 <= e1 and sig[e0 + 1].kind == "punct"
            and sig[e0 + 1].text == "("):
        return False
    close = find_matching(sig, e0 + 1)
    if close != e1:
        return False
    # last top-level argument
    depth = 0
    last_comma = None
    for j in range(e0 + 2, e1):
        t = sig[j]
        if t.kind == "punct" and t.text in ("(", "["):
            depth += 1
        elif t.kind == "punct" and t.text in (")", "]"):
            depth -= 1
        elif t.kind == "punct" and t.text == "," and depth == 0:
            last_comma = j
    return last_comma is not None and last_comma + 2 == e1 and sig[last_comma + 1].kind == "str"


def toplevel_clause_keyword(sig, e0, e1):
    """A FROM/WHERE/INTO/... at depth 0 in the expression would make wrapping it invalid."""
    depth = 0
    case_depth = 0
    for j in range(e0, e1 + 1):
        t = sig[j]
        if t.kind == "punct" and t.text in ("(", "["):
            depth += 1
        elif t.kind == "punct" and t.text in (")", "]"):
            depth -= 1
        elif t.kind == "ident" and depth == 0:
            if t.low == "case":
                case_depth += 1
            elif t.low == "end" and case_depth:
                case_depth -= 1
            elif case_depth == 0 and t.low in ("from", "where", "into", "group", "order", "limit", "union",
                                               "having", "offset", "except", "intersect", "window"):
                if t.low == "from" and j > 0 and _is_ident(sig[j - 1], "distinct"):
                    continue
                return t
    return None


class Analysis(object):
    def __init__(self, text, suite):
        self.text = text
        self.suite = suite
        self.regions, self.opaque = build_regions(text)
        self.accs, self.arrays, self.acc_info = detect_accumulators(self.regions)
        self.appends = []        # dicts
        self.checks = []         # dicts
        self.raises = []         # dicts (bare accumulator raise args)
        self.problems = []       # strings (hard errors for --apply)
        self._scan()

    def _scan(self):
        s = self.text
        for reg in self.regions:
            sig = reg.sig
            for i, iop, e0, semi in self_append_sites(reg):
                name = sig[i].low
                if name not in self.accs:
                    continue
                e1 = semi - 1
                wrapped = already_wrapped(sig, e0, e1)
                kw = toplevel_clause_keyword(sig, e0, e1)
                site = {"acc": name, "line": line_of(s, sig[i].start), "start": sig[e0].start,
                        "end": sig[e1].end, "wrapped": wrapped, "region_depth": reg.depth,
                        "literal_only": e0 == e1 and sig[e0].kind == "str",
                        "head": sig[e0].text.lower() if sig[e0].kind == "ident" else sig[e0].kind,
                        "first_kind": sig[e0].kind, "first_end": sig[e0].end}
                if kw is not None and not wrapped:
                    self.problems.append("%s:%d append has a top-level %r clause; wrap it by hand"
                                         % (self.suite, site["line"], kw.text))
                    site["unsafe_clause"] = kw.text
                self.appends.append(site)
            # final checks
            for i in range(len(sig) - 2):
                a, op, lit = sig[i], sig[i + 1], sig[i + 2]
                if not (a.kind == "ident" and a.low in self.accs):
                    continue
                if i > 0 and sig[i - 1].kind == "punct" and sig[i - 1].text == ".":
                    continue
                is_unsafe = op.kind == "op" and op.text in ("<>", "!=") and lit.kind == "str" and lit.text == "''"
                is_safe = (i + 4 < len(sig) and _is_ident(op, "is") and _is_ident(sig[i + 2], "distinct")
                           and _is_ident(sig[i + 3], "from") and sig[i + 4].kind == "str"
                           and sig[i + 4].text == "''")
                if not (is_unsafe or is_safe):
                    continue
                chk = {"acc": a.low, "line": line_of(s, a.start), "safe": is_safe,
                       "op_start": op.start, "op_end": op.end, "raise_args": []}
                # enclosing IF: walk back to `if`, forward to `then`, body to matching `end if`
                j = i - 1
                while j >= 0 and not _is_ident(sig[j], "if") and not (sig[j].kind == "punct" and sig[j].text == ";"):
                    j -= 1
                if j < 0 or not _is_ident(sig[j], "if"):
                    self.problems.append("%s:%d `%s <> ''` is not inside an IF condition" % (self.suite, chk["line"], a.text))
                    self.checks.append(chk)
                    continue
                k = i
                while k < len(sig) and not _is_ident(sig[k], "then"):
                    k += 1
                body_start = k + 1
                depth = 0
                m = body_start
                body_end = None
                while m < len(sig):
                    t = sig[m]
                    if _is_ident(t, "if") and not _is_ident(sig[m - 1], "end"):
                        depth += 1
                    elif _is_ident(t, "end") and m + 1 < len(sig) and _is_ident(sig[m + 1], "if"):
                        if depth == 0:
                            body_end = m
                            break
                        depth -= 1
                        m += 1
                    elif depth == 0 and t.kind == "ident" and t.low in ("elsif", "elseif", "else"):
                        body_end = m
                        break
                    m += 1
                if body_end is None:
                    self.problems.append("%s:%d final check has no matching END IF" % (self.suite, chk["line"]))
                    self.checks.append(chk)
                    continue
                chk["raise_args"] = self._raise_args(sig, body_start, body_end, a.low)
                if not chk["raise_args"]:
                    chk["no_raise"] = True
                self.checks.append(chk)
            # every bare-accumulator RAISE argument anywhere (for --check)
            for m in range(len(sig)):
                if _is_ident(sig[m], "raise"):
                    end = statement_end(sig, m)
                    if end is None:
                        continue
                    for arg in self._raise_args(sig, m, end + 1, None):
                        if arg["bare"]:
                            self.raises.append(arg)

    def _raise_args(self, sig, b0, b1, only):
        """Bare accumulator arguments of RAISE statements inside sig[b0:b1]."""
        out = []
        m = b0
        while m < b1:
            if not _is_ident(sig[m], "raise"):
                m += 1
                continue
            end = statement_end(sig, m)
            if end is None or end > b1:
                break
            # raise [level] 'fmt' , args [using ...] ;
            k = m + 1
            while k < end and sig[k].kind != "str":
                if sig[k].kind == "ident" and sig[k].low == "using":
                    break
                k += 1
            if k < end and sig[k].kind == "str":
                k += 1
                depth = 0
                arg0 = None
                args = []
                while k <= end:
                    t = sig[k]
                    if t.kind == "punct" and t.text in ("(", "["):
                        depth += 1
                    elif t.kind == "punct" and t.text in (")", "]"):
                        depth -= 1
                    if depth == 0 and ((t.kind == "punct" and t.text in (",", ";")) or _is_ident(t, "using")):
                        if arg0 is not None:
                            args.append((arg0, k - 1))
                        if t.kind == "punct" and t.text == ",":
                            arg0 = k + 1
                        else:
                            break
                    k += 1
                for a0, a1 in args:
                    if a0 == a1 and sig[a0].kind == "ident" and sig[a0].low in self.accs and \
                            (only is None or sig[a0].low == only):
                        out.append({"acc": sig[a0].low, "line": line_of(self.text, sig[a0].start),
                                    "start": sig[a0].start, "end": sig[a0].end, "bare": True})
                    elif (a1 - a0 >= 5 and _is_ident(sig[a0], "coalesce") and sig[a0 + 1].text == "("
                          and sig[a0 + 2].kind == "ident" and sig[a0 + 2].low in self.accs
                          and (only is None or sig[a0 + 2].low == only) and sig[a0 + 3].text == ","
                          and sig[a0 + 4].kind == "str" and sig[a0 + 5].text == ")" and a0 + 5 == a1):
                        out.append({"acc": sig[a0 + 2].low, "line": line_of(self.text, sig[a0].start),
                                    "start": sig[a0].start, "end": sig[a1].end, "bare": False})
            m = end + 1
        return out


# ------------------------------------------------------------------------------------------- rewrite
def rewrite_text(text, suite, transforms=("A", "B"), anchors=()):
    """anchors: append lines whose leading string literal gets `::text` (see --anchor)."""
    an = Analysis(text, suite)
    if an.problems:
        raise LexError("; ".join(an.problems))
    edits = []   # (start, end, replacement)
    if "B" in transforms:
        for site in an.appends:
            if site["wrapped"]:
                continue
            lab = label_for(suite, site["line"]).replace("'", "''")
            edits.append((site["start"], site["start"], "coalesce("))
            if site["line"] in anchors:
                if site["first_kind"] != "str" or site["first_end"] >= site["end"]:
                    raise LexError("%s:%d --anchor needs an append that starts with a string literal followed by ||"
                                   % (suite, site["line"]))
                edits.append((site["first_end"], site["first_end"], "::text"))
            edits.append((site["end"], site["end"], ", '%s')" % lab))
    if "A" in transforms:
        for chk in an.checks:
            if not chk["safe"]:
                before = " " if not text[chk["op_start"] - 1].isspace() else ""
                after = " " if chk["op_end"] >= len(text) or not text[chk["op_end"]].isspace() else ""
                edits.append((chk["op_start"], chk["op_end"], before + "is distinct from" + after))
            for arg in chk["raise_args"]:
                if not arg["bare"]:
                    continue
                edits.append((arg["start"], arg["start"], "coalesce("))
                edits.append((arg["end"], arg["end"], ", '%s')" % NULL_FINAL_MSG.replace("'", "''")))
    # apply right-to-left; at equal offsets keep insertion order stable (closers before openers never
    # collide because an expression is never empty)
    edits.sort(key=lambda e: (e[0], e[1]), reverse=True)
    out = text
    last = None
    for st, en, rep in edits:
        if last is not None and en > last:
            raise LexError("overlapping edits at offset %d" % st)
        out = out[:st] + rep + out[en:]
        last = st
    return out, an, edits


def check_text(text, suite):
    """Return list of violation strings (empty == clean)."""
    an = Analysis(text, suite)
    v = list(an.problems)
    for site in an.appends:
        if not site["wrapped"]:
            v.append("%s:%d unwrapped append to %s (wrap the appended expression in coalesce(..., '<label>'))"
                     % (suite, site["line"], site["acc"]))
    for chk in an.checks:
        if not chk["safe"]:
            v.append("%s:%d final check `%s <> ''` is NULL-unsafe (use `is distinct from ''`)"
                     % (suite, chk["line"], chk["acc"]))
        if chk.get("no_raise"):
            v.append("%s:%d final check on %s raises nothing with the accumulator" % (suite, chk["line"], chk["acc"]))
    for r in an.raises:
        v.append("%s:%d RAISE passes bare %s (use coalesce(%s, '%s'))" % (suite, r["line"], r["acc"], r["acc"], NULL_FINAL_MSG))
    for acc in sorted(an.accs):
        if not any(c["acc"] == acc for c in an.checks):
            v.append("%s: accumulator %s is never checked with `is distinct from ''`" % (suite, acc))
    return sorted(set(v), key=lambda x: (x.split(":")[0], int(re.match(r"[^:]*:(\d+)", x).group(1)) if re.match(r"[^:]*:(\d+)", x) else 0, x))


def inventory(paths):
    res = {"files": {}, "totals": {}}
    for p in paths:
        with open(p, encoding="utf-8") as f:
            text = f.read()
        an = Analysis(text, os.path.basename(p))
        per = {}
        for site in an.appends:
            d = per.setdefault(site["acc"], {"appends": 0, "already_wrapped": 0, "literal_only": 0,
                                             "multi_line": 0, "format": 0, "nested_region": 0})
            d["appends"] += 1
            d["already_wrapped"] += site["wrapped"]
            d["literal_only"] += site["literal_only"]
            d["format"] += site["head"] == "format"
            d["multi_line"] += "\n" in text[site["start"]:site["end"]]
            d["nested_region"] += site["region_depth"] > 1
        for chk in an.checks:
            d = per.setdefault(chk["acc"], {"appends": 0})
            d["final_checks"] = d.get("final_checks", 0) + 1
            d["final_checks_unsafe"] = d.get("final_checks_unsafe", 0) + (not chk["safe"])
        res["files"][os.path.basename(p)] = {
            "accumulators": per,
            "skipped": {k: v for k, v in an.acc_info.items() if v["kind"] != "failure-accumulator"},
            "opaque_dollar_bodies": [{"line": line_of(text, t.start), "why": why} for t, why in an.opaque],
            "problems": an.problems,
            "sites": sum(v.get("appends", 0) for v in per.values()),
        }
        for acc, d in per.items():
            tot = res["totals"].setdefault(acc, {"appends": 0, "final_checks": 0, "files": 0})
            tot["appends"] += d.get("appends", 0)
            tot["final_checks"] += d.get("final_checks", 0)
            tot["files"] += 1
        for acc, d in an.acc_info.items():
            if d["kind"] != "failure-accumulator":
                tot = res["totals"].setdefault(acc + " [" + d["kind"] + "]", {"appends": 0, "files": 0})
                tot["appends"] += d["appends"]
                tot["files"] += 1
    return res


def verify_roundtrip(orig, new, edits):
    """Byte-identity: deleting the inserted text (and restoring replaced ops) must give back orig."""
    # Reconstruct by applying the edits' inverse left-to-right on `new`.
    fwd = sorted(edits, key=lambda e: (e[0], e[1]))
    out = []
    pos_orig = 0
    for st, en, rep in fwd:
        out.append(orig[pos_orig:st])
        out.append(rep)
        pos_orig = en
    out.append(orig[pos_orig:])
    if "".join(out) != new:
        raise AssertionError("round-trip mismatch")
    # outside the edit spans every byte is unchanged and no newline was introduced
    for st, en, rep in edits:
        if "\n" in rep:
            raise AssertionError("an edit inserted a newline")
    if orig.count("\n") != new.count("\n"):
        raise AssertionError("line count changed")


def process(path, transforms, mode, outdir=None, suite=None, anchors=()):
    with open(path, encoding="utf-8", newline="") as f:
        orig = f.read()
    suite = suite or os.path.basename(path)
    anchors = {int(x.split(":")[1]) for x in anchors if x.split(":")[0] == suite}
    new, an, edits = rewrite_text(orig, suite, transforms, anchors)
    verify_roundtrip(orig, new, edits)
    again, _, edits2 = rewrite_text(new, suite, transforms)
    if again != new:
        raise AssertionError("%s: rewrite is not idempotent" % path)
    if set(transforms) >= {"A", "B"}:
        left = check_text(new, suite)
        if left:
            raise AssertionError("%s: still violates after rewrite:\n  %s" % (path, "\n  ".join(left)))
    if mode == "apply":
        if new != orig:
            with open(path, "w", encoding="utf-8", newline="") as f:
                f.write(new)
    else:
        os.makedirs(outdir, exist_ok=True)
        with open(os.path.join(outdir, os.path.basename(path)), "w", encoding="utf-8", newline="") as f:
            f.write(new)
    nb = sum(1 for e in edits if e[2] == "coalesce(") - (
        sum(1 for c in an.checks for r in c["raise_args"] if r["bare"]) if "A" in transforms else 0)
    na = sum(1 for c in an.checks if not c["safe"]) if "A" in transforms else 0
    return {"file": path, "appends_wrapped": nb, "final_checks_fixed": na, "changed": new != orig}


# ------------------------------------------------------------------------------------------- selftest
SELFTEST_CASES = []


def _case(name, src, expect, transforms=("A", "B"), suite="t.sql"):
    SELFTEST_CASES.append((name, src, expect, transforms, suite))


L = lambda n: "'" + label_for("t.sql", n) + "'"  # noqa: E731
N = "'" + NULL_FINAL_MSG + "'"

_case("semicolons and || inside strings",
      "do $$\ndeclare fails text := '';\nbegin\n  fails := fails || '[a; b || c] ' || v || 'x;y';\n"
      "  if fails <> '' then raise exception 'F: %', fails; end if;\nend $$;\n",
      "do $$\ndeclare fails text := '';\nbegin\n  fails := fails || coalesce('[a; b || c] ' || v || 'x;y', " + L(4) + ");\n"
      "  if fails is distinct from '' then raise exception 'F: %', coalesce(fails, " + N + "); end if;\nend $$;\n")

_case("doubled quotes, E-strings, $n params, $digits$ inside a string",
      "do $$\ndeclare fails text := '';\nbegin\n  fails := fails || E'[it\\'s; ok || ] ' || 'don''t; ' || 'pbkdf2$200000$aa';\n"
      "  execute 'select $1' using fails;\n  if fails != '' then\n    raise exception 'F: %', fails;\n  end if;\nend $$;\n",
      "do $$\ndeclare fails text := '';\nbegin\n  fails := fails || coalesce(E'[it\\'s; ok || ] ' || 'don''t; ' || 'pbkdf2$200000$aa', " + L(4) + ");\n"
      "  execute 'select $1' using fails;\n  if fails is distinct from '' then\n    raise exception 'F: %', coalesce(fails, " + N + ");\n  end if;\nend $$;\n")

_case("comments are not code; append spanning lines with comments inside",
      "-- fails := fails || 'not code';\n/* fails := fails || 'nor /* nested */ this'; */\ndo $body$\n"
      "declare fails text := ''; n int;\nbegin\n  fails := fails || '[X ' -- trailing; comment || here\n"
      "     || n /* inline; */ || '] '\n  ;\n  if fails <> '' then raise exception 'F %', fails; end if;\nend $body$;\n",
      "-- fails := fails || 'not code';\n/* fails := fails || 'nor /* nested */ this'; */\ndo $body$\n"
      "declare fails text := ''; n int;\nbegin\n  fails := fails || coalesce('[X ' -- trailing; comment || here\n"
      "     || n /* inline; */ || '] ', " + L(6) + ")\n  ;\n  if fails is distinct from '' then raise exception 'F %', coalesce(fails, " + N + "); end if;\nend $body$;\n")

_case("dollar-quoted strings inside the body; nested DO via EXECUTE; v_fail accumulator",
      "\\set ON_ERROR_STOP on\nbegin;\ndo $o$\ndeclare v_fail text := ''; v_def text;\nbegin\n"
      "  if position($q$'Month; YYYY' || x$q$ in v_def) > 0 then v_fail := v_fail || format(' [P %s]', v_def); end if;\n"
      "  execute $i$\n    do $$ declare fails text := ''; begin\n      fails := fails || 'inner ' || null::text;\n"
      "      if fails <> '' then raise exception 'inner: %', fails; end if;\n    end $$\n  $i$;\n"
      "  perform $p$prose that isn't code; fails := fails || 'x';$p$;\n"
      "  if v_fail <> '' then raise exception 'outer: %', v_fail; end if;\nend $o$;\nrollback;\n",
      "\\set ON_ERROR_STOP on\nbegin;\ndo $o$\ndeclare v_fail text := ''; v_def text;\nbegin\n"
      "  if position($q$'Month; YYYY' || x$q$ in v_def) > 0 then v_fail := v_fail || coalesce(format(' [P %s]', v_def), " + L(6) + "); end if;\n"
      "  execute $i$\n    do $$ declare fails text := ''; begin\n      fails := fails || coalesce('inner ' || null::text, " + L(9) + ");\n"
      "      if fails is distinct from '' then raise exception 'inner: %', coalesce(fails, " + N + "); end if;\n    end $$\n  $i$;\n"
      "  perform $p$prose that isn't code; fails := fails || 'x';$p$;\n"
      "  if v_fail is distinct from '' then raise exception 'outer: %', coalesce(v_fail, " + N + "); end if;\nend $o$;\nrollback;\n")

_case("appends that already coalesce; partial coalesce still wrapped; array builders untouched",
      "do $$\ndeclare fails text := ''; v_dd uuid[] := '{}'; v_d uuid;\nbegin\n"
      "  fails := fails || coalesce('[A ' || v || ']', '[A null]');\n"
      "  fails := fails || coalesce(v, 'null') || '] ';\n"
      "  v_dd := v_dd || v_d;\n"
      "  if fails <> '' then raise exception 'F: % (%)', fails, cardinality(v_dd); end if;\nend $$;\n",
      "do $$\ndeclare fails text := ''; v_dd uuid[] := '{}'; v_d uuid;\nbegin\n"
      "  fails := fails || coalesce('[A ' || v || ']', '[A null]');\n"
      "  fails := fails || coalesce(coalesce(v, 'null') || '] ', " + L(5) + ");\n"
      "  v_dd := v_dd || v_d;\n"
      "  if fails is distinct from '' then raise exception 'F: % (%)', coalesce(fails, " + N + "), cardinality(v_dd); end if;\nend $$;\n")

_case("no-space operators, upper case, = assignment, nested IF inside the final check, multiple raise args",
      "do $$\ndeclare FAILS text := ''; n int;\nbegin\n  if n>1 then FAILS:=FAILS||'[n]'||n; end if;\n"
      "  if n is null then fails = fails || '[null n]'; end if;\n"
      "  if FAILS<>'' then\n    if n > 0 then raise notice 'n=%', n; end if;\n    raise exception 'F(%): %', n, FAILS;\n  end if;\nend $$;\n",
      "do $$\ndeclare FAILS text := ''; n int;\nbegin\n  if n>1 then FAILS:=FAILS||coalesce('[n]'||n, " + L(4) + "); end if;\n"
      "  if n is null then fails = fails || coalesce('[null n]', " + L(5) + "); end if;\n"
      "  if FAILS is distinct from '' then\n    if n > 0 then raise notice 'n=%', n; end if;\n    raise exception 'F(%): %', n, coalesce(FAILS, " + N + ");\n  end if;\nend $$;\n")

_case("transform A only",
      "do $$\ndeclare fails text := '';\nbegin\n  fails := fails || '[x ' || null || ']';\n"
      "  if fails <> '' then raise exception 'F: %', fails; end if;\nend $$;\n",
      "do $$\ndeclare fails text := '';\nbegin\n  fails := fails || '[x ' || null || ']';\n"
      "  if fails is distinct from '' then raise exception 'F: %', coalesce(fails, " + N + "); end if;\nend $$;\n",
      transforms=("A",))

_case("similarly named identifiers and record fields are not accumulators",
      "do $$\ndeclare fails text := ''; my_fails text := ''; r record;\nbegin\n"
      "  my_fails := my_fails || 'x';\n  r.fails := r.fails || 'y';\n  fails := fails || 'z';\n"
      "  if fails <> '' then raise exception '%', fails; end if;\nend $$;\n",
      "do $$\ndeclare fails text := ''; my_fails text := ''; r record;\nbegin\n"
      "  my_fails := my_fails || 'x';\n  r.fails := r.fails || 'y';\n  fails := fails || coalesce('z', " + L(6) + ");\n"
      "  if fails is distinct from '' then raise exception '%', coalesce(fails, " + N + "); end if;\nend $$;\n")

_case("CASE expression and parenthesised subquery with FROM inside the appended expression",
      "do $$\ndeclare fails text := '';\nbegin\n  fails := fails || '[' || (select string_agg(a || ';' || b, ',' order by a) from t where c = 'x;y') ||\n"
      "    case when 1 = 1 then ' a' else ' b' end || extract(epoch from now())::int || '] ';\n"
      "  if fails <> '' then raise exception '%', fails; end if;\nend $$;\n",
      "do $$\ndeclare fails text := '';\nbegin\n  fails := fails || coalesce('[' || (select string_agg(a || ';' || b, ',' order by a) from t where c = 'x;y') ||\n"
      "    case when 1 = 1 then ' a' else ' b' end || extract(epoch from now())::int || '] ', " + L(4) + ");\n"
      "  if fails is distinct from '' then raise exception '%', coalesce(fails, " + N + "); end if;\nend $$;\n")


def selftest():
    ok = 0
    failures = []
    src = ("do $$\ndeclare fails text := ''; v_j jsonb;\nbegin\n  fails := fails || '[P ' || coalesce(v_j->'t'::text, 'null') || '] ';\n"
           "  if fails <> '' then raise exception '%', fails; end if;\nend $$;\n")
    exp = ("do $$\ndeclare fails text := ''; v_j jsonb;\nbegin\n  fails := fails || coalesce('[P '::text || coalesce(v_j->'t'::text, 'null') || '] ', "
           + L(4) + ");\n  if fails is distinct from '' then raise exception '%', coalesce(fails, " + N + "); end if;\nend $$;\n")
    got, _, edits = rewrite_text(src, "t.sql", ("A", "B"), {4})
    if got != exp:
        failures.append("anchor:\n--- expected\n%s\n--- got\n%s" % (exp, got))
    else:
        verify_roundtrip(src, got, edits)
        ok += 1
    for name, src, expect, transforms, suite in SELFTEST_CASES:
        try:
            got, an, edits = rewrite_text(src, suite, transforms)
            verify_roundtrip(src, got, edits)
            if got != expect:
                failures.append("%s:\n--- expected\n%s\n--- got\n%s" % (name, expect, got))
                continue
            again, _, _ = rewrite_text(got, suite, transforms)
            if again != got:
                failures.append("%s: not idempotent" % name)
                continue
            if set(transforms) >= {"A", "B"} and check_text(got, suite):
                failures.append("%s: --check still flags the output: %s" % (name, check_text(got, suite)))
                continue
            if set(transforms) >= {"A", "B"} and src != got and not check_text(src, suite):
                failures.append("%s: --check does not flag the input" % name)
                continue
            ok += 1
        except Exception as e:  # noqa: BLE001
            failures.append("%s: %s: %s" % (name, type(e).__name__, e))
    # lexer sanity: unterminated constructs are errors, not silent passes
    for bad in ["do $$ begin fails := fails || 'x; end $$;", "select 'abc", "/* open", 'select "x']:
        try:
            build_regions(bad)
            if bad.startswith("do $$"):
                # the $$ body lexes as opaque (unterminated string inside) -> no regions with code
                r, opaque = build_regions(bad)
                if not opaque:
                    failures.append("unterminated string inside a body should make it opaque: %r" % bad)
                    continue
            else:
                failures.append("lexer accepted %r" % bad)
                continue
            ok += 1
        except LexError:
            ok += 1
    # a top-level FROM in an append is refused, not mangled
    try:
        rewrite_text("do $$ declare fails text := ''; begin fails := fails || x from t; "
                     "if fails <> '' then raise exception '%', fails; end if; end $$;", "t.sql")
        failures.append("append with a top-level FROM was not refused")
    except LexError:
        ok += 1
    total = ok + len(failures)
    if failures:
        print("SELFTEST FAILED (%d/%d passed)" % (ok, total))
        for f in failures:
            print(" -", f)
        return 1
    print("SELFTEST OK (%d/%d cases)" % (ok, total))
    return 0


# ------------------------------------------------------------------------------------------- main
def main(argv):
    import argparse
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    g = ap.add_mutually_exclusive_group(required=True)
    g.add_argument("--apply", action="store_true")
    g.add_argument("--check", action="store_true")
    g.add_argument("--out", metavar="DIR")
    g.add_argument("--inventory", action="store_true")
    g.add_argument("--selftest", action="store_true")
    ap.add_argument("--transforms", default="A,B", help="comma list of A,B (default A,B)")
    ap.add_argument("--suite-name", help="label name to use instead of the file's basename (single file only)")
    ap.add_argument("--anchor", action="append", default=[], metavar="SUITE.sql:LINE",
                    help="B regroups `acc || 'lit' || x` as `acc || coalesce('lit' || x, ..)`; when x is jsonb/an "
                         "array that resolves to jsonb||jsonb / an array op (typecheck.py reports 22P02 etc.). "
                         "--anchor makes that site `coalesce('lit'::text || x, ..)`, restoring text concatenation.")
    ap.add_argument("files", nargs="*")
    a = ap.parse_args(argv)
    if a.selftest:
        return selftest()
    transforms = tuple(x.strip().upper() for x in a.transforms.split(",") if x.strip())
    if not a.files:
        ap.error("no files")
    if a.inventory:
        print(json.dumps(inventory(a.files), indent=1, sort_keys=True))
        return 0
    if a.check:
        bad = []
        for p in a.files:
            with open(p, encoding="utf-8") as f:
                bad.extend(check_text(f.read(), os.path.basename(p)))
        for b in bad:
            print(b)
        print("CHECK %s: %d violation(s) in %d file(s)" % ("FAILED" if bad else "OK", len(bad), len(a.files)),
              file=sys.stderr)
        return 1 if bad else 0
    rc = 0
    for p in a.files:
        try:
            r = process(p, transforms, "apply" if a.apply else "out", a.out, a.suite_name, a.anchor)
            print("%s: wrapped %d append(s), fixed %d final check(s)%s" % (
                p, r["appends_wrapped"], r["final_checks_fixed"], "" if r["changed"] else " (unchanged)"))
        except (LexError, AssertionError) as e:
            print("ERROR %s: %s" % (p, e), file=sys.stderr)
            rc = 2
    return rc


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
