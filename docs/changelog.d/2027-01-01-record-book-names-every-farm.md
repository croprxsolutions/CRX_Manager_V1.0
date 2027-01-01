## 2027-01-01 - The Record Book and Lot Trace name every farm on a spray record

A spray record can cover the fields of two farms. The Record Book named only its first field and its own customer, and picking the second farm found nothing. Lot Trace named only the job's customer, so in a recall the other farm could be missed.

- **Record Book (Application Records):** names every field and every farm of a record. The customer filter finds it under each farm, lists inactive farms too, and the export says the same. Beside other fields, one filed at 0 acres reads "(0 ac)": the 0 can mean not sprayed or left blank. An applicator who may not read a farm's name sees "another farm".
- **Lot Trace:** Customer names every farm that owns a field of the record. A farm whose fields there were all filed at 0 acres reads "(0 ac)", so nobody takes it for sprayed and nobody misses it. When an owner cannot be read, or a record changes during the search, a red line says a farm may be missing. A row whose lot a correction cleared keeps the job's customer, and the page says so.

Screens only: no database change, and nobody sees a record they could not open before.
