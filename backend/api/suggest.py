"""
Detects what kind of data a sheet holds (production, sales, service...) from its
column names and suggests ready-made calculated columns, measures and rules.
Suggestions are only proposals — the user adds the ones that fit.
"""

import re

R = lambda p: re.compile(p, re.I)  # noqa: E731

PROD_QTY = R(r"(prod(uced|uction)?\s*(qty|quantity|pcs|nos|count)?$|^prod\b|output|total\s*(qty|quantity|pcs)|"
             r"qty\s*(prod|produced|made|manufactured|inspected|checked)|(input|inspected|checked|ok\s*\+\s*ng)\s*qty|"
             r"production|manufactured|built|good\s*\+|total\s*produced)")
REJ = R(r"(rej|reject|scrap|\bng\b|defect|rework|fail|nok|not\s*ok|ncr)")
NOT_REJ_COUNT = R(r"(%|percent|pct|rate|ppm|ratio|type|reason|code|cause|remark|category|desc|status)")
GOOD = R(r"(ok\s*qty|good\s*qty|accepted\s*qty|pass\s*qty|^ok$|^good$)")
DOWNTIME = R(r"(down\s*time|downtime|breakdown|idle|stoppage|loss\s*time)")
SETUP = R(r"(setup|set\s*up|trial|sample|first\s*piece|changeover|dummy|test\s*run|ramp)")
SETUP_VAL = R(r"^(yes|y|true|1|setup|set\s*up|trial|sample|first\s*piece|changeover|dummy|test)$")

REVENUE = R(r"(sales|revenue|turnover|net\s*(amount|value|sales)|invoice\s*(amount|value)|billing|gross\s*amount|^amount$|total\s*amount|order\s*value)")
QTY = R(r"(^qty$|quantity|units|volume|pcs|nos|sold\s*qty)")
COST = R(r"(cost|cogs|purchase\s*price|expense)")
DISCOUNT = R(r"(discount|rebate|markdown)")
ORDER_ID = R(r"(order\s*(no|id|number|#)|invoice\s*(no|id|number|#)|bill\s*(no|id)|txn|transaction\s*id|so\s*no)")
CUSTOMER = R(r"(customer|client|buyer|party|account\s*name|dealer|distributor)")
RETURN = R(r"(return|refund|credit\s*note)")

SLA = R(r"(sla|breach|overdue|late|delayed|within\s*tat)")
RESOLUTION = R(r"(resolution|tat|turn\s*around|time\s*to\s*(close|resolve|fix)|ageing|aging|lead\s*time|days\s*open|hours)")
YES = R(r"^(yes|y|true|1|breached|late|overdue|delayed|missed)$")


def _num(types, pattern, exclude=None):
    return [c for c, t in types.items() if t == "numeric" and pattern.search(c) and not (exclude and exclude.search(c))]


def _cat(types, pattern):
    return [c for c, t in types.items() if t == "category" and pattern.search(c)]


def _b(c):
    return f"[{c}]"


def suggest(df, types, existing_names=()):
    existing = {n.lower() for n in existing_names}
    out = {"domain": None, "domains": [], "items": []}

    def add(kind, name, formula, why, fmt=None, better=None, group=None):
        if name.lower() in existing or any(i["name"].lower() == name.lower() for i in out["items"]):
            return
        item = {"kind": kind, "name": name, "formula": formula, "why": why, "group": group}
        if fmt:
            item["format"] = fmt
        if better:
            item["better"] = better
        out["items"].append(item)

    # ---------------- Production / quality
    prod = _num(types, PROD_QTY, exclude=REJ)
    good = _num(types, GOOD)
    rej_cols = [c for c in _num(types, REJ) if not NOT_REJ_COUNT.search(c) and c not in prod and c not in good]
    if prod or rej_cols:
        out["domains"].append("Production / quality")
        g = "Production / quality"
        total_rej = None
        if len(rej_cols) >= 2:
            total_rej = "Total Rejection"
            add("column", total_rej, " + ".join(f"COALESCE({_b(c)}, 0)" for c in rej_cols),
                f"Adds up the {len(rej_cols)} rejection columns ({', '.join(rej_cols[:4])}{'…' if len(rej_cols) > 4 else ''}) per row. Empty cells count as 0.", group=g)
        elif rej_cols:
            total_rej = rej_cols[0]
        produced = prod[0] if prod else None
        if not produced and good and total_rej:
            produced = "Total Produced"
            add("column", produced, f"COALESCE({_b(good[0])}, 0) + COALESCE({_b(total_rej)}, 0)",
                f"No production column found, so production = {good[0]} + rejections.", group=g)
        if total_rej:
            add("measure", "Rejection Qty", f"SUM({_b(total_rej)})", "Total rejected quantity.", better="lower", group=g)
        if total_rej and produced:
            add("measure", "Rejection %", f"SUM({_b(total_rej)}) / SUM({_b(produced)}) * 100",
                "Rejected ÷ produced. Calculated per group (machine, shift…) as a true ratio — not an average of row percentages.",
                fmt="percent", better="lower", group=g)
            add("measure", "Yield %", f"(1 - SUM({_b(total_rej)}) / SUM({_b(produced)})) * 100",
                "Share of good output.", fmt="percent", better="higher", group=g)
            add("measure", "PPM", f"SUM({_b(total_rej)}) / SUM({_b(produced)}) * 1000000",
                "Defective parts per million produced.", better="lower", group=g)
        if produced:
            add("measure", "Production Qty", f"SUM({_b(produced)})", "Total quantity produced.", better="higher", group=g)
        for c in rej_cols[:6] if len(rej_cols) >= 2 and produced else []:
            add("measure", f"{c} %", f"SUM({_b(c)}) / SUM({_b(produced)}) * 100",
                f"Rejection % from {c} only — compare which rejection type hurts most.", fmt="percent", better="lower", group=g)
        for c in _num(types, DOWNTIME)[:1]:
            add("measure", "Total Downtime", f"SUM({_b(c)})", f"Sum of {c}.", better="lower", group=g)
        for c in _cat(types, SETUP)[:2]:
            vals = [str(v) for v in df[c].dropna().unique()[:50]]
            hit = next((v for v in vals if SETUP_VAL.match(v.strip())), None)
            if hit is not None:
                add("rule", f"Exclude {c} = {hit}", f'{_b(c)} = "{hit}"',
                    f"Setup/trial rows usually shouldn't count towards production or rejection. Removes rows where {c} is '{hit}'.", group=g)
                if total_rej and produced:
                    add("measure", "Rejection % (excl. setup)",
                        f'SUM(IF({_b(c)} = "{hit}", 0, {_b(total_rej)})) / SUM(IF({_b(c)} = "{hit}", 0, {_b(produced)})) * 100',
                        f"Same as Rejection % but ignores rows where {c} is '{hit}' (keeps the rows for other analyses).",
                        fmt="percent", better="lower", group=g)

    # ---------------- Sales
    rev = _num(types, REVENUE, exclude=re.compile(r"(%|rate|percent|discount|cost|tax)", re.I))
    qty = [c for c in _num(types, QTY) if c not in rev and not REJ.search(c) and not PROD_QTY.search(c)]
    cost = _num(types, COST)
    disc = _num(types, DISCOUNT, exclude=re.compile(r"(%|rate|percent)", re.I))
    order = [c for c, t in types.items() if ORDER_ID.search(c)]
    cust = _cat(types, CUSTOMER)
    if rev:
        g = "Sales"
        out["domains"].append(g)
        r = rev[0]
        add("measure", "Total Sales", f"SUM({_b(r)})", f"Sum of {r}.", better="higher", group=g)
        if qty:
            add("measure", "Units Sold", f"SUM({_b(qty[0])})", f"Sum of {qty[0]}.", better="higher", group=g)
            add("measure", "Avg Selling Price", f"SUM({_b(r)}) / SUM({_b(qty[0])})", "Sales ÷ units (weighted average price).", better="higher", group=g)
        if cost:
            add("measure", "Margin %", f"(SUM({_b(r)}) - SUM({_b(cost[0])})) / SUM({_b(r)}) * 100",
                f"(Sales − {cost[0]}) ÷ Sales.", fmt="percent", better="higher", group=g)
            add("measure", "Gross Profit", f"SUM({_b(r)}) - SUM({_b(cost[0])})", "Sales minus cost.", better="higher", group=g)
        if disc:
            add("measure", "Discount %", f"SUM({_b(disc[0])}) / (SUM({_b(r)}) + SUM({_b(disc[0])})) * 100",
                "Discount given as a share of list value.", fmt="percent", better="lower", group=g)
        if order:
            add("measure", "Orders", f"DISTINCT({_b(order[0])})", f"Number of distinct {order[0]}.", better="higher", group=g)
            add("measure", "Avg Order Value", f"SUM({_b(r)}) / DISTINCT({_b(order[0])})", "Sales ÷ number of orders.", better="higher", group=g)
        if cust:
            add("measure", "Active Customers", f"DISTINCT({_b(cust[0])})", f"Distinct {cust[0]} count.", better="higher", group=g)
        ret = _num(types, RETURN)
        if ret:
            add("measure", "Return %", f"SUM({_b(ret[0])}) / SUM({_b(r)}) * 100", f"{ret[0]} ÷ Sales.", fmt="percent", better="lower", group=g)

    # ---------------- Service / tickets
    sla = [c for c in _cat(types, SLA) if 2 <= df[c].nunique() <= 6]
    res = _num(types, RESOLUTION)
    if sla or res:
        g = "Service / tickets"
        out["domains"].append(g)
        add("measure", "Tickets", "COUNT()", "Number of rows (tickets).", group=g)
        for c in sla[:1]:
            vals = [str(v) for v in df[c].dropna().unique()]
            hit = next((v for v in vals if YES.match(v.strip())), None)
            if hit:
                add("measure", "SLA Breach %", f'COUNTIF({_b(c)} = "{hit}") / COUNT() * 100',
                    f"Share of rows where {c} is '{hit}'.", fmt="percent", better="lower", group=g)
        for c in res[:1]:
            add("measure", f"Avg {c}", f"AVG({_b(c)})", f"Average {c}.", better="lower", group=g)

    # ---------------- Generic status columns (any domain)
    for c, t in types.items():
        if t != "category" or not re.search(r"status|result|outcome|verdict|disposition", c, re.I):
            continue
        vals = [str(v) for v in df[c].dropna().unique()[:12]]
        bad = next((v for v in vals if re.search(r"reject|fail|\bng\b|not ?ok|nok|scrap|hold|defect", v, re.I)), None)
        if bad and 2 <= len(vals) <= 12:
            add("measure", f"{bad} rate (rows)", f'COUNTIF({_b(c)} = "{bad}") / COUNT() * 100',
                f"Share of rows where {c} is '{bad}'.", fmt="percent", better="lower", group="General")

    out["domain"] = out["domains"][0] if out["domains"] else None
    return out
