#!/usr/bin/env python3
"""Generate a sample multi-problem HydroOJ-compatible .zip archive for testing /ops bulk import."""

import io
import os
import sys
import zipfile


def build_demo_zip(out_path: str) -> None:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        # Problem 1: P2001 区间前缀和查询
        zf.writestr(
            "P2001/problem.yaml",
            "pid: P2001\ntitle: 静态区间和查询（前缀和模板）\ndifficulty: 入门\ntag:\n  - 前缀和\n  - 数组\n",
        )
        zf.writestr("P2001/testdata/config.yaml", "time: 1000ms\nmemory: 128m\n")
        zf.writestr(
            "P2001/problem_zh.md",
            """### 题目描述

给定长度为 $n$ 的整数数组 $a_1, \\dots, a_n$ 与 $q$ 次询问 $[l, r]$，每次输出 $\\sum_{i=l}^{r} a_i$。

```input1
5 2
1 2 3 4 5
1 3
2 5
```

```output1
6
14
```
""",
        )
        zf.writestr(
            "P2001/solution.md",
            """### 解题思路

预处理前缀和 $s_i = s_{i-1} + a_i$，每次询问 $O(1)$ 输出 $s_r - s_{l-1}$。

```cpp
#include <bits/stdc++.h>
using namespace std;

int main() {
    ios::sync_with_stdio(false);
    cin.tie(nullptr);
    int n, q;
    cin >> n >> q;
    vector<long long> s(n + 1, 0);
    for (int i = 1; i <= n; ++i) {
        long long x;
        cin >> x;
        s[i] = s[i - 1] + x;
    }
    while (q--) {
        int l, r;
        cin >> l >> r;
        cout << (s[r] - s[l - 1]) << "\\n";
    }
    return 0;
}
```
""",
        )
        zf.writestr("P2001/testdata/1.in", "5 2\n1 2 3 4 5\n1 3\n2 5\n")
        zf.writestr("P2001/testdata/1.out", "6\n14\n")
        zf.writestr("P2001/testdata/2.in", "4 2\n10 -5 8 7\n1 4\n2 3\n")
        zf.writestr("P2001/testdata/2.out", "20\n3\n")
        zf.writestr("P2001/testdata/3.in", "3 1\n1000000000 1000000000 1000000000\n1 3\n")
        zf.writestr("P2001/testdata/3.out", "3000000000\n")

    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    with open(out_path, "wb") as f:
        f.write(buf.getvalue())
    print(f"Generated HydroOJ demo package: {out_path} ({len(buf.getvalue())} bytes)")


if __name__ == "__main__":
    target = sys.argv[1] if len(sys.argv) > 1 else "demo_hydro_problems.zip"
    build_demo_zip(target)
