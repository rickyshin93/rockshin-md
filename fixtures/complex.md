# 复杂文档验收 Complex Markdown

这是一份用于验收的文档，混合了 **粗体**、*斜体*、~~删除线~~、`inline code`、[链接](https://mygo.run) 和自动链接 https://github.com/egoist/mygo 。一行足够长的中文段落用来检查换行与行高：性能是最高的指标，编辑器只渲染视口内的内容，所以两万行的文档和两百行的文档打字手感应当一致。

[toc]

## 列表与任务

- 无序列表第一项，这一项故意写得很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长，用来检查悬挂缩进是否对齐
  - 嵌套项 A
    - 第三层 `code`
  - 嵌套项 B
- 第二项

1. 有序列表
2. 第二步
10. 第十步

- [x] 已完成的任务
- [ ] 未完成的任务
- [ ] 带 **格式** 的任务

## 引用

> 简洁是可靠的先决条件。
> —— Edsger W. Dijkstra
>
> - 引用里的列表
> - 第二项

---

## 代码

```ts
// 斐波那契
export function fib(n: number): number {
  return n < 2 ? n : fib(n - 1) + fib(n - 2);
}
const answer: string = `fib(10) = ${fib(10)}`;
```

```go
package main

import "fmt"

func main() {
	for i := range 3 {
		fmt.Println("hello", i)
	}
}
```

```python
def greet(name: str) -> str:
    """一段很长的行，用来检查 PDF 里代码不会被裁掉：aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"""
    return f"Hello, {name}!"
```

    缩进代码块
    第二行

## 表格

| 功能 | 状态 | 说明 |
|:-----|:----:|-----:|
| Mermaid | ✅ | 流程图、时序图、甘特图 |
| 图片 | ✅ | 粘贴、拖入，存到 `assets/` |
| PDF | ✅ | A4，**可复制**文本 |

## 图片

![本地渐变图](assets/gradient.png)

行内图片 ![小图](assets/gradient.png) 之后继续写字。

缩小过的图片 <img src="assets/gradient.png" alt="三成宽" width="30%"> 写成 HTML。

## Mermaid

```mermaid
flowchart LR
    A[打开 Markdown] --> B{复杂?}
    B -- 是 --> C[视口渲染]
    B -- 否 --> C
    C --> D[导出 PDF]
```

```mermaid
sequenceDiagram
    participant 页面
    participant Go
    页面->>Go: SetContent(text)
    Go-->>页面: ok
    页面->>Go: ExportPDF()
    Go-->>页面: path
```

```mermaid
gantt
    title 首版计划
    dateFormat YYYY-MM-DD
    section 编辑器
    Live preview :done, a1, 2026-11-28, 1d
    PDF 导出     :active, a2, after a1, 1d
```

```mermaid
pie title 时间去哪了
    "写代码" : 45
    "调 WebKit" : 35
    "写文档" : 20
```

## HTML

<div align="center">
  <strong>居中的 HTML</strong><br>
  <img src="assets/gradient.png" width="120" alt="html 图片">
</div>

<!-- 这是注释，应当保持为源码 -->

<details>
<summary>折叠内容</summary>

里面是 **Markdown**，前后都有空行。

- 列表也在里面

</details>

## 公式与脚注

质能方程 $E = mc^2$ 是行内公式，价格 $5 和 $10 不是公式。这里有一个脚注[^1]，还有一个[^note]。

$$
\int_{-\infty}^{\infty} e^{-x^2}\,dx = \sqrt{\pi}
$$

[^1]: 第一个脚注的内容。
[^note]: 带名字的脚注，含 **格式**。

### 转义与特殊字符

\*不是斜体\*，1 < 2 && 3 > 2，&copy; 2026，emoji 🚀，全角符号「」。

Setext 标题
-----------

最后一段。
