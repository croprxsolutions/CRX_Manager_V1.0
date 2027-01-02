## 2027-01-02 - The logbook files carry the details the record already has

The application logbook's CSV and PDF left out things that were filed or already loaded. Screen and file code only: no database change, no stored record changes, and a farm's logbook still shows only that farm's own fields.

- **State:** the FAA logbook shows the state of a field that has no county, instead of a dash. The CSV and PDF now carry county and state too, under "County / State".
- **Legal description:** in both files of every logbook. The CSV has its own column; the PDF prints it under the field name. It is the one on file for the field today, and the heading says so.
- **Products:** both files show each product's filed rate per acre and "[Restricted use]". The PDF puts one product on a line. A rate that was not filed per acre keeps its own unit, and a missing unit says "unit not filed".
- **Amounts filed in words:** an older record can hold words where a number belongs. The files show those words and say they are not a measured number. A blank amount reads "amount not known", never 0.
- **Volume:** the PDF prints the unit beside the volume. The CSV has a "Volume unit" column, so the volumes stay numbers.
- **PDF that cannot be made:** the page now says so and suggests the CSV, instead of showing nothing.

Checked with the page's tests and by looking at real PDFs made from invented records. Not checked in a browser.
