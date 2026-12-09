import { describe, expect, it } from "vitest";
import { formatDescription as f } from "../catalog/description";

describe("formatDescription", () => {
  it("turns spec tables into label/value pairs and drops seller-only rows", () => {
    const html = `<h3 id="x">Specification</h3><table><tbody>
      <tr><td><p>Product Name</p></td><td><p>30pcs Oyster Shells<br/></p></td></tr>
      <tr><td><p>Main material</p></td><td><p>oyster shell</p></td></tr>
      <tr><td><p>MOQ</p></td><td><p>1 Piece</p></td></tr>
      <tr><td><p>Size</p></td><td><p>3-5&nbsp;cm</p></td></tr>
    </tbody></table>`;
    expect(f(html)).toEqual({ paragraphs: [], specs: [["Main material", "oyster shell"], ["Size", "3-5 cm"]] });
  });

  it("reads 'Label: value' and tab-separated paragraphs, keeps prose, and drops images and item codes", () => {
    const html = `<p>Specification</p><p>Item Code:W2391P167709</p><p>Main Color:Light Gray</p><p>Number of Items\t:10</p>
      <p>Ships From:\tUnited States</p><p><img src="https://cf.cjdropshipping.com/a.jpg"></p>
      <p>&nbsp;* <b>Natural seashells for crafting</b>: hand-picked and cleaned, ready to paint or glue.</p>`;
    const r = f(html);
    expect(r.specs).toEqual([["Main Color", "Light Gray"], ["Number of Items", "10"]]);
    expect(r.paragraphs).toEqual(["Natural seashells for crafting: hand-picked and cleaned, ready to paint or glue."]);
  });

  it("drops empty headings like 'Size:' and 'Packing list:'", () => {
    expect(f("<p>Size:</p><p>Choose one size up for a loose fit.</p><p>Packing list:</p>").paragraphs).toEqual(["Choose one size up for a loose fit."]);
  });

  it("leaves plain text descriptions as paragraphs", () => {
    expect(f("Soft cotton rope toy.\nGood for chewing and tug games.")).toEqual({ paragraphs: ["Soft cotton rope toy.", "Good for chewing and tug games."], specs: [] });
  });
});
