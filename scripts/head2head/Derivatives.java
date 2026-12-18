package org.opensourcephysics.cabrillo.tracker;

import java.io.*;
import java.nio.file.*;
import java.util.*;

// Read rows of evenly spaced Cartesian marks in metres. Empty frames are NaN.
public final class Derivatives {
    public static void main(String[] args) throws Exception {
        Locale.setDefault(Locale.ROOT);
        try (var out = new PrintWriter(args[1])) {
            for (String line : Files.readAllLines(Path.of(args[0]))) {
                String[] s = line.split(",");
                int n = (s.length-2)/2;
                double fps = Double.parseDouble(s[1]);
                double[] x = new double[n], y = new double[n];
                boolean[] valid = new boolean[n];
                for (int i=0; i<n; i++) {
                    x[i] = Double.parseDouble(s[2+2*i]);
                    y[i] = Double.parseDouble(s[3+2*i]);
                    valid[i] = Double.isFinite(x[i]) && Double.isFinite(y[i]);
                }
                Object[] v = new FirstDerivative().evaluate(new Object[]{new int[]{1,0,1,n},x,y,valid});
                Object[] a = new SecondDerivative().evaluate(new Object[]{new int[]{2,0,1,n},x,y,valid});
                Object[] b = new BounceDerivatives().evaluate(new Object[]{new int[]{3,0,1,n},x,y,valid});
                for (int i=0; i<n; i++) {
                    out.print(s[0]+","+i);
                    for (Object[] result : new Object[][]{v,a,b}) {
                        int from = result==a ? 2 : 0;
                        int to = result==v ? 2 : 4;
                        for (int j=from; j<to; j++) {
                            out.print(","+((double[])result[j])[i]*(j<2 ? fps : fps*fps));
                        }
                    }
                    out.println();
                }
            }
        }
    }
}
