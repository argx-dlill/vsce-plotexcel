## Generate, then edit

Right-click a folder in the Explorer and choose **Render in Rows**.

plotExcel walks the folder, works out how many pages each file has, and writes
a table with one row per page:

```
Description                  Plot
figs / 01-Iris.pdf, page 1   figs/01-Iris.pdf::page 1::resolution 150
figs / 01-Iris.pdf, page 2   figs/01-Iris.pdf::page 2::resolution 150
```

Then it renders the table straight away, and the workbook opens in Excel. The
table stays behind in the plotExcel view in the Explorer: it is the thing you
edit, and rendering it again picks up what you changed.

To open the table first and render when you are ready, turn off
`plotexcel.renderAfterGenerate`.
