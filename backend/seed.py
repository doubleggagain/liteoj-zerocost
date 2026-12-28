"""Seed 5 verified OI problems (5 testcases + C++17 solutions each) and 3 starter Problem Lists (题单)."""

from .db import execute, fetch_one
from .importer import upsert_problem_with_testcases

SEED_PROBLEMS = [
    {
        "id": "P1001",
        "title": "A + B 高精度热身（64位整数）",
        "difficulty": "入门",
        "tags": "语法基础,模拟",
        "time_limit_ms": 1000,
        "memory_limit_mb": 128,
        "sample_in": "18 24",
        "sample_out": "42",
        "statement_md": """### 题目描述

给定两个整数 $A$ 和 $B$，请输出它们的和 $A + B$。

注意数据范围可能超过 32 位有符号整数（`int`），在 C++ 中请使用 `long long`。

### 输入格式

一行两个以空格分隔的整数 $A, B$（$-10^{15} \\le A, B \\le 10^{15}$）。

### 输出格式

一行一个整数，表示 $A + B$ 的值。""",
        "solution_md": """### 解题思路

注意 $|A|, |B| \\le 10^{15}$，使用 64 位整数 `long long` 直接读入相加即可，时间复杂度 $O(1)$。

```cpp
#include <iostream>
using namespace std;

int main() {
    long long a, b;
    if (cin >> a >> b) {
        cout << (a + b) << "\\n";
    }
    return 0;
}
```""",
        "testcases": [
            {"in": "18 24\n", "out": "42\n"},
            {"in": "-100 100\n", "out": "0\n"},
            {"in": "0 0\n", "out": "0\n"},
            {"in": "1000000000000 2500000000000\n", "out": "3500000000000\n"},
            {"in": "-999999999999999 1000000000000000\n", "out": "1\n"},
        ],
    },
    {
        "id": "P1002",
        "title": "斐波那契数列取模",
        "difficulty": "入门",
        "tags": "递推,数学",
        "time_limit_ms": 1000,
        "memory_limit_mb": 128,
        "sample_in": "10",
        "sample_out": "55",
        "statement_md": """### 题目描述

斐波那契数列满足 $F_0 = 0, F_1 = 1$，且对于 $n \\ge 2$ 有：

$$F_n = (F_{n-1} + F_{n-2}) \\bmod 1000000007$$

给定正整数 $n$，请计算 $F_n \\bmod (10^9 + 7)$。

### 输入格式

一行一个整数 $n$（$1 \\le n \\le 10^6$）。

### 输出格式

一行一个整数，表示 $F_n \\bmod 1000000007$。""",
        "solution_md": """### 解题思路

用两个滚动变量维护前两项并在每步对 $10^9 + 7$ 取模，空间复杂度 $O(1)$，时间复杂度 $O(n)$。

```cpp
#include <iostream>
using namespace std;

int main() {
    int n;
    cin >> n;
    const long long MOD = 1000000007LL;
    long long a = 0, b = 1;
    for (int i = 2; i <= n; ++i) {
        long long c = (a + b) % MOD;
        a = b;
        b = c;
    }
    cout << b << "\\n";
    return 0;
}
```""",
        "testcases": [
            {"in": "1\n", "out": "1\n"},
            {"in": "2\n", "out": "1\n"},
            {"in": "10\n", "out": "55\n"},
            {"in": "50\n", "out": "586268941\n"},
            {"in": "100000\n", "out": "873876091\n"},
        ],
    },
    {
        "id": "P1003",
        "title": "有序数组首次出现位置（二分查找）",
        "difficulty": "普及-",
        "tags": "二分,排序",
        "time_limit_ms": 1000,
        "memory_limit_mb": 128,
        "sample_in": "6 4\n1 2 4 4 4 9",
        "sample_out": "3",
        "statement_md": """### 题目描述

给定一个长度为 $n$ 的**非递减**整数序列 $a_1, a_2, \\dots, a_n$（下标从 $1$ 开始）以及目标值 $x$。

请你找出 $x$ 在序列中**第一次出现的位置下标**；若 $x$ 不存在，输出 `-1`。

### 输入格式

第一行两个整数 $n, x$（$1 \\le n \\le 2 \\times 10^5, -10^9 \\le x \\le 10^9$）。
第二行 $n$ 个非递减整数 $a_1, a_2, \\dots, a_n$。

### 输出格式

一行一个整数，表示首次出现的 $1$-based 下标，或 `-1`。""",
        "solution_md": """### 解题思路

标准左边界二分（或 `std::lower_bound`），检查找到的位置是否等于 $x$，单次查询 $O(\\log n)$。

```cpp
#include <iostream>
#include <vector>
#include <algorithm>
using namespace std;

int main() {
    ios::sync_with_stdio(false);
    cin.tie(nullptr);
    int n;
    long long x;
    cin >> n >> x;
    vector<long long> a(n);
    for (int i = 0; i < n; ++i) cin >> a[i];
    auto it = lower_bound(a.begin(), a.end(), x);
    if (it != a.end() && *it == x) {
        cout << (it - a.begin() + 1) << "\\n";
    } else {
        cout << -1 << "\\n";
    }
    return 0;
}
```""",
        "testcases": [
            {"in": "6 4\n1 2 4 4 4 9\n", "out": "3\n"},
            {"in": "5 7\n1 3 5 9 11\n", "out": "-1\n"},
            {"in": "5 1\n1 1 1 1 1\n", "out": "1\n"},
            {"in": "7 15\n-5 0 2 8 10 12 15\n", "out": "7\n"},
            {"in": "1 -9\n-9\n", "out": "1\n"},
        ],
    },
    {
        "id": "P1004",
        "title": "最大连续子段和",
        "difficulty": "普及-",
        "tags": "动态规划,贪心",
        "time_limit_ms": 1000,
        "memory_limit_mb": 128,
        "sample_in": "7\n2 -4 3 -1 2 -4 3",
        "sample_out": "4",
        "statement_md": """### 题目描述

给定一个长度为 $n$ 的整数序列 $a_1, a_2, \\dots, a_n$，请选出其中**非空连续的一段**，使得这段数字之和最大。

### 输入格式

第一行一个正整数 $n$（$1 \\le n \\le 2 \\times 10^5$）。
第二行 $n$ 个整数 $a_i$（$-10^9 \\le a_i \\le 10^9$）。

### 输出格式

一行一个整数，表示最大非空连续子段和。""",
        "solution_md": """### 解题思路

设 $dp_i$ 为以 $a_i$ 结尾的最大非空子段和，则 $dp_i = \\max(a_i, dp_{i-1} + a_i)$（Kadane 算法），注意全为负数时答案取最大单元素，必须使用 `long long`。

```cpp
#include <iostream>
#include <algorithm>
using namespace std;

int main() {
    ios::sync_with_stdio(false);
    cin.tie(nullptr);
    int n;
    cin >> n;
    long long cur = -4e18, ans = -4e18;
    for (int i = 0; i < n; ++i) {
        long long x;
        cin >> x;
        cur = max(x, cur + x);
        ans = max(ans, cur);
    }
    cout << ans << "\\n";
    return 0;
}
```""",
        "testcases": [
            {"in": "7\n2 -4 3 -1 2 -4 3\n", "out": "4\n"},
            {"in": "5\n-8 -3 -6 -2 -5\n", "out": "-2\n"},
            {"in": "6\n10 20 -5 15 -40 30\n", "out": "40\n"},
            {"in": "1\n-1000000000\n", "out": "-1000000000\n"},
            {"in": "5\n1000000000 1000000000 1000000000 -5 10\n", "out": "3000000005\n"},
        ],
    },
    {
        "id": "P1005",
        "title": "单源最短路径（标准版 Dijkstra）",
        "difficulty": "普及/提高-",
        "tags": "图论,最短路,优先队列",
        "time_limit_ms": 1000,
        "memory_limit_mb": 128,
        "sample_in": "4 6 1\n1 2 2\n2 3 2\n2 4 1\n1 3 5\n3 4 3\n1 4 4",
        "sample_out": "0 2 4 3",
        "statement_md": """### 题目描述

给定一个包含 $n$ 个点、$m$ 条有向非负权边的图和起点 $s$，请输出从起点 $s$ 到每个点 $1, 2, \\dots, n$ 的最短路径长度；若某点不可达，则对应位置输出 `-1`。

### 输入格式

第一行三个正整数 $n, m, s$（$1 \\le n \\le 10^5, 1 \\le m \\le 2 \\times 10^5$）。
接下来 $m$ 行，每行三个整数 $u, v, w$（$0 \\le w \\le 10^9$），表示一条从 $u$ 到 $v$ 权值为 $w$ 的有向边。

### 输出格式

一行 $n$ 个以空格分隔的整数，第 $i$ 个数表示 $s$ 到 $i$ 的最短距离（不可达输出 `-1`）。""",
        "solution_md": """### 解题思路

非负权图采用堆优化 Dijkstra 算法，使用小根堆维护 `(dist, u)`，跳过过期堆顶状态，时间复杂度 $O((n + m) \\log m)$。

```cpp
#include <iostream>
#include <vector>
#include <queue>
using namespace std;

int main() {
    ios::sync_with_stdio(false);
    cin.tie(nullptr);
    int n, m, s;
    cin >> n >> m >> s;
    vector<vector<pair<int, long long>>> adj(n + 1);
    for (int i = 0; i < m; ++i) {
        int u, v;
        long long w;
        cin >> u >> v >> w;
        adj[u].push_back({v, w});
    }
    const long long INF = (1LL << 60);
    vector<long long> dist(n + 1, INF);
    priority_queue<pair<long long, int>, vector<pair<long long, int>>, greater<pair<long long, int>>> pq;
    dist[s] = 0;
    pq.push({0, s});
    while (!pq.empty()) {
        auto [d, u] = pq.top();
        pq.pop();
        if (d != dist[u]) continue;
        for (auto [v, w] : adj[u]) {
            if (dist[u] + w < dist[v]) {
                dist[v] = dist[u] + w;
                pq.push({dist[v], v});
            }
        }
    }
    for (int i = 1; i <= n; ++i) {
        cout << (dist[i] == INF ? -1 : dist[i]) << (i == n ? '\\n' : ' ');
    }
    return 0;
}
```""",
        "testcases": [
            {"in": "4 6 1\n1 2 2\n2 3 2\n2 4 1\n1 3 5\n3 4 3\n1 4 4\n", "out": "0 2 4 3\n"},
            {"in": "3 1 1\n1 2 7\n", "out": "0 7 -1\n"},
            {"in": "3 3 2\n2 1 5\n1 3 4\n2 3 12\n", "out": "5 0 9\n"},
            {"in": "4 5 1\n1 2 0\n2 3 0\n3 4 0\n1 4 10\n2 4 5\n", "out": "0 0 0 0\n"},
            {"in": "5 6 1\n1 2 1000000000\n2 3 1000000000\n3 4 1000000000\n4 5 1000000000\n1 5 5000000000\n1 3 2500000000\n", "out": "0 1000000000 2000000000 3000000000 4000000000\n"},
        ],
    },
]

SEED_PROBLEM_LISTS = [
    {
        "id": "L01",
        "title": "语法与递推入门必刷",
        "category": "入门题单",
        "description": "面向零基础与 CSP-J 入门学员，巩固 64 位整数输入输出与线性递推取模规范。",
        "sort_order": 1,
        "problem_ids": ["P1001", "P1002"],
    },
    {
        "id": "L02",
        "title": "基础算法：二分查找与线性 DP",
        "category": "算法基础",
        "description": "掌握单调序列边界二分模板与 O(n) 动态规划状态转移，消除边界死循环与爆 int 错误。",
        "sort_order": 2,
        "problem_ids": ["P1003", "P1004"],
    },
    {
        "id": "L03",
        "title": "图论专项：最短路核心模板",
        "category": "图论进阶",
        "description": "从邻接表存图到堆优化 Dijkstra 标准实现，覆盖不连通判定与 64 位边权溢出易错点。",
        "sort_order": 3,
        "problem_ids": ["P1005"],
    },
]


def ensure_seed_data() -> None:
    count_row = fetch_one("SELECT COUNT(*) AS cnt FROM problems")
    if count_row and int(count_row["cnt"]) > 0:
        return

    for p in SEED_PROBLEMS:
        upsert_problem_with_testcases(
            pid=p["id"],
            title=p["title"],
            statement_md=p["statement_md"],
            testcases=p["testcases"],
            difficulty=p["difficulty"],
            tags=p["tags"],
            time_limit_ms=p["time_limit_ms"],
            memory_limit_mb=p["memory_limit_mb"],
            sample_in=p["sample_in"],
            sample_out=p["sample_out"],
            solution_md=p["solution_md"],
        )

    for pl in SEED_PROBLEM_LISTS:
        execute(
            """
            INSERT INTO problem_lists (id, title, category, description, sort_order, is_public)
            VALUES (%s, %s, %s, %s, %s, 1)
            """,
            (pl["id"], pl["title"], pl["category"], pl["description"], pl["sort_order"]),
        )
        for idx, pid in enumerate(pl["problem_ids"], start=1):
            execute(
                "INSERT INTO problem_list_items (list_id, problem_id, item_order) VALUES (%s, %s, %s)",
                (pl["id"], pid, idx),
            )
