BEGIN {
    while ((status = (getline entry < allow)) > 0) {
        if (split(entry, part, " ") == 0 || part[1] ~ /^#/) continue
        allowed[part[1] " " part[2]] = 1
    }
    if (status < 0) { print "check-domain: cannot read " allow; bad = 1 }
    split("str bool u8 u16 u32 u64 i8 i16 i32 i64 f16 f32 f64 char usize isize buf std.text.Char std.text.Ascii", names, " ")
    for (n in names) primitive[names[n]] = 1
    split("impl trait service layer bundle extern", names, " ")
    for (n in names) unsupported[names[n]] = 1
}

FNR == 1 {
    if (current != "") analyze()
    current = FILENAME
    rel = substr(FILENAME, length(root) + 1)
    seen++
    is_test = (rel ~ /(_tests|_spec)\.blood$/ || rel ~ /(^|\/)tests\.blood$/)
    count = 0
    block = 0
    quoted = 0
    interpolated = 0
}

{ lex($0) }

END {
    if (current != "") analyze()
    for (key in allowed) {
        if (!(key in used)) { print "check-domain: allow list entry matches no public function: " key; bad = 1 }
    }
    if (bad) exit 1
    print "check-domain: ok (" seen " files)"
}

function report(line, message) {
    print rel ":" line ": " message
    bad = 1
}

function push(token) {
    count++
    tok[count] = token
    at[count] = FNR
}

function lex(text,    i, j, n, c, d, word) {
    n = length(text)
    i = 1
    while (i <= n) {
        c = substr(text, i, 1)
        if (block) {
            if (substr(text, i, 3) == "\"\"\"") { block = 0; i += 3; continue }
            i++
            continue
        }
        if (quoted) {
            if (c == "\\") { i += 2; continue }
            if (interpolated > 0) {
                if (c == "{") interpolated++
                else if (c == "}") interpolated--
                else if (c == "\"") report(FNR, "a string inside an interpolation cannot be checked")
                i++
                continue
            }
            if (substr(text, i, 2) == "$$") { i += 2; continue }
            if (substr(text, i, 2) == "${") { interpolated = 1; i += 2; continue }
            if (c == "\"") quoted = 0
            i++
            continue
        }
        if (substr(text, i, 2) == "//") return
        if (c == "\"") {
            if (substr(text, i, 3) == "\"\"\"") {
                if (!is_test) report(FNR, "a block string cannot be checked")
                block = 1
                i += 3
                continue
            }
            quoted = 1
            i++
            continue
        }
        if (c == "\047") {
            j = i + (substr(text, i + 1, 1) == "\\" ? 3 : 2)
            while (j <= n && substr(text, j, 1) != "\047") j++
            push("CHAR")
            i = j + 1
            continue
        }
        if (c ~ /[A-Za-z_]/) {
            j = i + 1
            while (j <= n) {
                d = substr(text, j, 1)
                if (d ~ /[A-Za-z0-9_]/) j++
                else if (d == "." && substr(text, j + 1, 1) ~ /[A-Za-z_]/) j++
                else break
            }
            word = substr(text, i, j - i)
            if (word == "r" && substr(text, j) ~ /^#*"/) report(FNR, "a raw string cannot be checked")
            push(word)
            i = j
            continue
        }
        if (c == " " || c == "\t" || c == "\r") { i++; continue }
        if (substr(text, i, 2) == "->") { push("->"); i += 2; continue }
        push(c)
        i++
    }
}

function analyze(    i, depth, t, key, pair, owner) {
    tok[count + 1] = ""
    tok[count + 2] = ""
    check_derives()
    if (is_test) return
    split("", brand)
    split("", owners)
    depth = 0
    i = 1
    while (i <= count) {
        t = tok[i]
        if (t == "needs") report(at[i], "needs is not allowed in the domain")
        if (depth == 0 && (t in unsupported)) report(at[i], t " is not allowed in the domain")
        if (depth == 0 && tok[i + 1] ~ /^[A-Za-z_]/) {
            if (t == "fn") { i = check_fn(i); continue }
            if (t == "struct" || t == "enum") { i = check_type(i); continue }
            if (t == "const" || t == "type") { i = check_alias(i); continue }
        }
        if (t == "{") depth++
        if (t == "}") depth--
        i++
    }
    for (key in owners) {
        owner = owners[key]
        if (brand[owner] != "1 1") report(1, "allow list entry " key " needs " owner " to be a struct with one priv field in this file")
    }
}

function check_derives(    i, j, nest) {
    for (i = 1; i <= count; i++) {
        if (tok[i] != "@" || tok[i + 1] != "derive") continue
        nest = 0
        for (j = i + 2; j <= count; j++) {
            if (tok[j] == "(") nest++
            else if (tok[j] == ")") { if (--nest == 0) break }
            else if (tok[j] == "std.Json" || tok[j] == "Json") report(at[j], "deriving std.Json is not allowed: decoding skips the constructor")
        }
    }
}

function visibility(i,    j) {
    j = i - 1
    if (tok[j] == "linear") j--
    if (j >= 1 && (tok[j] == "pub" || tok[j] == "priv")) return tok[j]
    return "bare"
}

function closing(open,    j, nest) {
    nest = 0
    for (j = open; j <= count; j++) {
        if (tok[j] == "{") nest++
        else if (tok[j] == "}") { if (--nest == 0) return j }
    }
    return count
}

function check_fn(i,    name, vis, j, nest, t, k, key, exempt, owner) {
    name = tok[i + 1]
    vis = visibility(i)
    if (vis == "bare") report(at[i], name " must be declared pub or priv")
    nest = 0
    for (j = i + 2; j <= count; j++) {
        t = tok[j]
        if (t == "(" || t == "[") nest++
        else if (t == ")" || t == "]") nest--
        else if (nest == 0 && t == "{") {
            if (tok[j - 1] == "fails" || tok[j - 1] == "needs" || tok[j - 1] == "from" || tok[j - 1] == "ensures") j = closing(j)
            else break
        }
    }
    for (k = i + 2; k < j; k++) {
        if (tok[k] == "needs") report(at[k], "needs is not allowed in the domain")
    }
    if (vis == "priv") return j
    key = rel " " name
    exempt = (key in allowed)
    if (exempt) {
        used[key] = 1
        owner = name
        sub(/\.[^.]*$/, "", owner)
        owners[key] = owner
    }
    for (k = i + 2; k < j; k++) {
        if (tok[k] == "mut") report(at[k], "public function " name " takes a mut argument")
        if (!exempt && (tok[k] in primitive)) report(at[k], "public function " name " exposes the primitive type " tok[k])
    }
    return j
}

function check_type(i,    kind, name, vis, open, close_at, k, nest, angle, fields, hidden, shown, field) {
    kind = tok[i]
    name = tok[i + 1]
    vis = visibility(i)
    if (vis == "bare") report(at[i], name " must be declared pub or priv")
    angle = 0
    for (open = i + 2; open <= count; open++) {
        if (tok[open] == "<") angle++
        else if (tok[open] == ">") angle--
        else if (angle == 0 && (tok[open] == "{" || tok[open] == "(")) break
    }
    if (tok[open] == "(") { report(at[i], name " is a tuple type, which cannot be checked"); return open }
    close_at = closing(open)
    for (k = open; k <= close_at; k++) {
        if (tok[k] == "needs") report(at[k], "needs is not allowed in the domain")
    }
    if (kind == "enum") {
        if (vis != "priv") {
            for (k = open + 1; k < close_at; k++) {
                if (tok[k] in primitive) report(at[k], "public enum " name " exposes the primitive type " tok[k])
            }
        }
        return close_at + 1
    }
    nest = 0
    fields = 0
    hidden = 0
    shown = 0
    field = ""
    for (k = open + 1; k < close_at; k++) {
        if (tok[k] == "(" || tok[k] == "[" || tok[k] == "<" || tok[k] == "{") nest++
        else if (tok[k] == ")" || tok[k] == "]" || tok[k] == ">" || tok[k] == "}") nest--
        if (nest == 0 && tok[k + 1] == ":" && tok[k] ~ /^[A-Za-z_]/) {
            fields++
            field = tok[k]
            shown = (tok[k - 1] != "priv")
            if (!shown) hidden++
        } else if (shown && vis != "priv" && (tok[k] in primitive)) {
            report(at[k], "public field " name "." field " exposes the primitive type " tok[k])
        }
    }
    brand[name] = fields " " hidden
    return close_at + 1
}

function starts_item(j) {
    if (tok[j] ~ /^(pub|priv|linear|@|namespace|test|needs)$/ || (tok[j] in unsupported)) return 1
    return tok[j] ~ /^(fn|struct|enum|type|const)$/ && tok[j + 1] ~ /^[A-Za-z_]/
}

function check_alias(i,    name, vis, j) {
    name = tok[i + 1]
    vis = visibility(i)
    if (vis == "bare") report(at[i], name " must be declared pub or priv")
    if (vis != "priv") {
        for (j = i + 2; j <= count && !starts_item(j); j++) {
            if (tok[j] in primitive) report(at[j], "public item " name " exposes the primitive type " tok[j])
        }
    }
    return i + 2
}
